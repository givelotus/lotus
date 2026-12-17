"""SHRINCS, CHECKDATASIG (0xbd) and CHECKDATASIGVERIFY (0xc6) algorithms 7, 8
and 9, against the shared vectors (vectors/shrincs_vectors.json, from the
BIP 363 reference code) and the BIP's own verifier. The context is empty."""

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
CHECKDATASIG, CHECKDATASIGVERIFY = 0xbd, 0xc6
DROP, NOT, ONE = 0x79, 0x9c, 0x4e


def num(v: int, width: int = 16) -> bytes:
    return v.to_bytes(width, "little", signed=True)


def operands(row: dict) -> tuple[bytes, ...]:
    """Witness order: signature message key N(algorithm), the algorithm on
    top; the row's BIP 363 mode m is algorithm 7 + m."""
    h = lambda k: bytes.fromhex(row[k])
    return h("sig"), h("msg"), h("pubkey"), num(7 + row["mode"])


def bip_verdict(row: dict, ctx: bytes) -> bool:
    sig, msg, key = bytes.fromhex(row["sig"]), bytes.fromhex(row["msg"]), bytes.fromhex(row["pubkey"])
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
        """(plain, verify): what CHECKDATASIG pushes, whether VERIFY passes.
        Raises VMError when the opcode is a script error."""
        self.assertTrue(self.run_script(bytes([CHECKDATASIG, DROP, ONE]), args).success)
        try:
            plain = self.run_script(bytes([CHECKDATASIG]), args).success
        except VMError:
            plain = False
        # The Boolean is canonical: NOT of it succeeds exactly when it is false.
        try:
            self.assertEqual(self.run_script(bytes([CHECKDATASIG, NOT]), args).success, not plain)
        except VMError:
            self.assertTrue(plain)
        try:
            passed = self.run_script(bytes([CHECKDATASIGVERIFY, ONE]), args).success
        except VMError as exc:
            self.assertEqual(str(exc), "CHECKDATASIGVERIFY false")
            passed = False
        return plain, passed

    def test_retired_bytes_are_unassigned(self):
        # 0xfb and 0xfc were CHECKSHRINCS(VERIFY); they succeed again.
        for op in (0xfb, 0xfc):
            self.assertNotIn(op, ASSIGNED)
            self.assertTrue(success_scan(bytes([op]), self.profile))

    def test_pinned_reference(self):
        self.assertEqual(VECTORS["bip_commit"], BIP_COMMIT)
        self.assertEqual(VECTORS["reference_sha256"], BIP_SHA256)
        self.assertEqual(hashlib.sha256((VECTORS_DIR / "_bip363_shrincs.py").read_bytes()).hexdigest(), BIP_SHA256)

    def test_vectors(self):
        kinds = set()
        opcode_rows = 0
        for group, expected in (("valid", True), ("invalid", False)):
            for row in VECTORS[group]:
                with self.subTest(row["name"]):
                    sig, msg, key, _ = operands(row)
                    ctx = bytes.fromhex(row["ctx"])
                    self.assertEqual(verify(msg, sig, ctx, key, row["mode"]), expected)
                    self.assertEqual(bip_verdict(row, ctx), expected)
                    if len(msg) != 32:
                        # CHECKDATASIG takes only a 32-byte message.
                        with self.assertRaises(VMError) as caught:
                            self.run_script(bytes([CHECKDATASIG]), operands(row))
                        self.assertEqual(str(caught.exception), "CHECKDATASIG message width")
                        continue
                    # The opcode verifies under the empty context only: a
                    # row checked under another context gets the empty
                    # context's verdict (the *_wrong_ctx rows were signed
                    # under the empty one).
                    want = bip_verdict(row, b"")
                    if not ctx:
                        self.assertEqual(want, expected)
                    self.assertEqual(self.verdicts(operands(row)), (want, want))
                    opcode_rows += 1
                    if want and expected:
                        kinds.add(row["kind"])
        self.assertEqual(kinds, {"stateful", "stateless"})
        self.assertGreater(opcode_rows, 30)

    def test_algorithm_restricts_the_path(self):
        for row in VECTORS["valid"]:
            sig, msg, key, _ = operands(row)
            if len(msg) != 32 or row["ctx"]:
                continue
            stateless = sig[0] == 0xff
            with self.subTest(row["name"]):
                self.assertEqual(self.verdicts((sig, msg, key, num(7))), (True, True))
                self.assertEqual(self.verdicts((sig, msg, key, num(8))), (not stateless,) * 2)
                self.assertEqual(self.verdicts((sig, msg, key, num(9))), (stateless,) * 2)

    def test_malformed_operands_are_script_errors(self):
        row = VECTORS["valid"][0]
        sig, msg, key, algorithm = operands(row)
        bad = {
            "algorithm -1": ((sig, msg, key, num(-1)), "CHECKDATASIG algorithm"),
            "algorithm 10": ((sig, msg, key, num(10)), "CHECKDATASIG algorithm"),
            "algorithm one byte": ((sig, msg, key, b"\x07"), None),
            "algorithm 6, 48-byte key": ((sig, msg, key, num(6)), "CHECKDATASIG ML-DSA key encoding"),
            "key 47": ((sig, msg, key[:47], algorithm), "CHECKDATASIG SHRINCS key encoding"),
            "key 49": ((sig, msg, key + b"\x00", algorithm), "CHECKDATASIG SHRINCS key encoding"),
            "message 31": ((sig, msg[:31], key, algorithm), "CHECKDATASIG message width"),
            "message 33": ((sig, msg + b"\x00", key, algorithm), "CHECKDATASIG message width"),
            "message empty": ((sig, b"", key, algorithm), "CHECKDATASIG message width"),
        }
        for name, (args, error) in bad.items():
            for script in (bytes([CHECKDATASIG]), bytes([CHECKDATASIGVERIFY, ONE])):
                with self.subTest(name, script=script.hex()), self.assertRaises(VMError) as caught:
                    self.run_script(script, args)
                if error is not None:
                    self.assertEqual(str(caught.exception), error)

    def test_bad_signatures_are_false(self):
        row = VECTORS["valid"][0]
        sig, msg, key, algorithm = operands(row)
        for name, s in {"empty": b"", "one byte": b"\x00", "indicator ff short": b"\xff" * 548,
                        "8192 bytes": bytes(8192), "truncated": sig[:-1]}.items():
            with self.subTest(name):
                self.assertEqual(self.verdicts((s, msg, key, algorithm)), (False, False))

    def test_static_charge(self):
        cases = sorted({len(bytes.fromhex(row["sig"])) for row in VECTORS["valid"] + VECTORS["invalid"]})
        cases += [0, 531, 532, 548, 4615, 5776, 5777, 8192]
        for L in cases:
            for algorithm in (7, 8, 9):
                args = (bytes(L), bytes(32), bytes(48), num(algorithm))
                # A witness algorithm: the pass cannot read it, and pays
                # CHECKDATASIG's fallback, above every SHRINCS price.
                self.assertEqual(self.charge(bytes([CHECKDATASIG]), args), 1 + r.SIG_ED25519)
                self.assertGreater(r.SIG_ED25519_VERIFY, r.shrincs_charge(7, 8192))
                # A constant algorithm just before the opcode prices it.
                constant = r.shrincs_charge(algorithm, L)
                literal = bytes([0x4d + algorithm])
                self.assertEqual(self.charge(literal + bytes([CHECKDATASIG]), args[:3]), 2 + 2 + constant)
                self.assertEqual(self.charge(literal + bytes([CHECKDATASIGVERIFY, ONE]), args[:3]),
                                 3 + 2 + constant + 2)

    def test_formula(self):
        self.assertEqual(r.shrincs_charge(7, 5777), r.SHRINCS_STATELESS + 1)
        self.assertEqual(r.shrincs_charge(9, 5777), r.SHRINCS_STATELESS + 1)
        self.assertEqual(r.shrincs_charge(8, 5777), r.SHRINCS_STATEFUL + 255 * r.SHRINCS_LEVEL + 1)
        self.assertEqual(r.shrincs_charge(7, 4615), r.SHRINCS_STATEFUL + 255 * r.SHRINCS_LEVEL + 1)
        self.assertEqual(r.shrincs_charge(9, 548), r.SHRINCS_STATEFUL + r.SHRINCS_LEVEL + 1)
        self.assertEqual(r.shrincs_charge(7, 0), r.SHRINCS_STATEFUL + 1)
        self.assertEqual(r.shrincs_charge(7, 8192), r.SHRINCS_STATELESS + 1)
        # Every SHRINCS price is below the fallback a nonconstant algorithm pays.
        for verify_form in (False, True):
            fallback = r.checkdatasig_charge(None, r.SIG_ED25519, verify=verify_form)
            self.assertGreater(fallback, max(r.shrincs_charge(a, L) for a in (7, 8, 9)
                                             for L in (0, 548, 4615, 5777, 8192)))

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
