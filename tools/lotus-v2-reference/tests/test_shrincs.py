"""SHRINCS (BIP 363 v0.2.0) in CHECKDATASIG(VERIFY) (0xbd/0xc6) and
CHECKDATAMULTISIG(VERIFY) (0xfd/0xfe) as algorithms 7, 8, and 9 against the
shared vectors (vectors/shrincs_vectors.json) and the BIP's own verifier."""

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
CHECKDATASIG, CHECKDATASIGVERIFY = 0xbd, 0xc6
CHECKDATAMULTISIG, CHECKDATAMULTISIGVERIFY = 0xfd, 0xfe


def num(v: int, width: int = 16) -> bytes:
    return v.to_bytes(width, "little", signed=True)


def operands(row: dict) -> tuple[bytes, ...]:
    """Witness order: sig msg key N(algorithm), the algorithm on top."""
    h = lambda k: bytes.fromhex(row[k])
    return h("sig"), h("msg"), h("pubkey"), num(row["algorithm"])


def bip_verdict(row: dict) -> bool:
    sig, msg, key, _ = operands(row)
    alg = row["algorithm"]
    if alg == 8 and sig[:1] == b"\xff" or alg == 9 and sig[:1] != b"\xff":
        return False
    return bip.shrincs_verify(msg, sig, b"", key)


class ShrincsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.profile = approved_vm_profile()

    def test_nonempty_signing_context(self):
        cases = [row for row in VECTORS["invalid"]
                 if row["name"].startswith("nonempty_context_")]
        self.assertEqual({row["algorithm"] for row in cases}, {7, 8, 9})
        for row in cases:
            sig, msg, key, _ = operands(row)
            self.assertTrue(bip.shrincs_verify(msg, sig, b"x", key))
            self.assertFalse(bip.shrincs_verify(msg, sig, b"", key))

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

    def test_retired_opcodes_are_unassigned(self):
        self.assertNotIn(0xfb, ASSIGNED)
        self.assertNotIn(0xfc, ASSIGNED)
        self.assertTrue(success_scan(bytes([0xfb]), self.profile))
        self.assertTrue(success_scan(bytes([0xfc]), self.profile))

    def test_pinned_reference(self):
        self.assertEqual(VECTORS["bip_commit"], BIP_COMMIT)
        self.assertEqual(VECTORS["reference_sha256"], BIP_SHA256)
        self.assertEqual(hashlib.sha256((VECTORS_DIR / "_bip363_shrincs.py").read_bytes()).hexdigest(), BIP_SHA256)

    def test_vectors(self):
        kinds = set()
        for group, expected in (("valid", True), ("invalid", False)):
            for row in VECTORS[group]:
                with self.subTest(row["name"]):
                    sig, msg, key, _ = operands(row)
                    self.assertEqual(verify(msg, sig, b"", key, row["algorithm"] - 7), expected)
                    self.assertEqual(bip_verdict(row), expected)
                    self.assertEqual(self.verdicts(operands(row)), (expected, expected))
                    if expected:
                        kinds.add(row["kind"])
        self.assertEqual(kinds, {"stateful", "stateless"})

    def test_algorithm_restricts_the_path(self):
        for row in VECTORS["valid"]:
            sig, msg, key, _ = operands(row)
            stateless = sig[0] == 0xff
            with self.subTest(row["name"]):
                self.assertEqual(self.verdicts((sig, msg, key, num(7))), (True, True))
                self.assertEqual(self.verdicts((sig, msg, key, num(8))), (not stateless, not stateless))
                self.assertEqual(self.verdicts((sig, msg, key, num(9))), (stateless, stateless))

    def test_malformed_operands_are_script_errors(self):
        row = VECTORS["valid"][0]
        sig, msg, key, alg = operands(row)
        bad = {
            "alg -1": (sig, msg, key, num(-1)),
            "alg 10": (sig, msg, key, num(10)),
            "alg one byte": (sig, msg, key, b"\x07"),
            "key 47": (sig, msg, key[:47], alg),
            "key 49": (sig, msg, key + b"\x00", alg),
        }
        for name, args in bad.items():
            for script in (bytes([CHECKDATASIG]), bytes([CHECKDATASIGVERIFY, ONE])):
                with self.subTest(name, script=script.hex()), self.assertRaises(VMError) as caught:
                    self.run_script(script, args)
                self.assertNotEqual(str(caught.exception), "CHECKDATASIGVERIFY false")
        # An empty message is an operand, not an error.
        self.assertEqual(self.verdicts((sig, b"", key, alg)), (False, False))

    def test_bad_signatures_are_false(self):
        row = VECTORS["valid"][0]
        sig, msg, key, alg = operands(row)
        for name, s in {"empty": b"", "one byte": b"\x00", "indicator ff short": b"\xff" * 548,
                        "8192 bytes": bytes(8192), "truncated": sig[:-1]}.items():
            with self.subTest(name):
                self.assertEqual(self.verdicts((s, msg, key, alg)), (False, False))

    def test_multisig_shrincs(self):
        valid_sf = next(v for v in VECTORS["valid"] if v["kind"] == "stateful" and v["name"] == "uxmss_d4_ctr0")
        valid_sl = next(v for v in VECTORS["valid"] if v["kind"] == "stateless" and v["name"] == "uxmss_d4_stateless")
        sig_sf = bytes.fromhex(valid_sf["sig"])
        msg_sf = bytes.fromhex(valid_sf["msg"])
        pk = bytes.fromhex(valid_sf["pubkey"])
        # 1-of-2 with stateful sig on alg 7 and alg 8
        args = (b"\x01", sig_sf, msg_sf, pk, bytes(48))
        script = bytes([0x4e, 0x4f, 0x4d + 7, CHECKDATAMULTISIG])
        self.assertTrue(self.run_script(script, args).success)
        # Charge uses m * shrincs_charge(7, max_sig, msg)
        expected_charge = len(script) + 2 + 2 + 2 + r.shrincs_charge(7, len(sig_sf), len(msg_sf))
        self.assertEqual(self.charge(script, args), expected_charge)
        # 1-of-1 stateless on alg 9
        sig_sl = bytes.fromhex(valid_sl["sig"])
        msg_sl = bytes.fromhex(valid_sl["msg"])
        args_sl = (b"\x01", sig_sl, msg_sl, pk)
        script_sl = bytes([0x4e, 0x4e, 0x4d + 9, CHECKDATAMULTISIGVERIFY, ONE])
        self.assertTrue(self.run_script(script_sl, args_sl).success)
        expected_sl = len(script_sl) + 2 + 2 + 2 + r.shrincs_charge(9, len(sig_sl), len(msg_sl)) + 2
        self.assertEqual(self.charge(script_sl, args_sl), expected_sl)

    def test_static_charge(self):
        cases = []
        for row in VECTORS["valid"] + VECTORS["invalid"]:
            sig, msg, key, _ = operands(row)
            cases.append((len(sig), len(msg), row["algorithm"]))
        cases += [(5777, 32, 8), (8192, 8192, 7), (0, 0, 7), (531, 0, 7), (532, 0, 7),
                  (548, 1024, 7), (4615, 32, 9), (8192, 32, 8)]
        for L, m, alg in cases:
            args = (bytes(L), bytes(m), bytes(48), num(alg))
            # A witness algorithm: falls back to CHECKDATASIG's unknown-alg price.
            self.assertEqual(self.charge(bytes([CHECKDATASIG]), args), 1 + r.SIG_ED25519)
            self.assertEqual(self.charge(bytes([CHECKDATASIGVERIFY, ONE]), args), 2 + r.SIG_ED25519_VERIFY + 2)
            # A constant algorithm just before the opcode prices SHRINCS.
            constant = r.shrincs_charge(alg, L, m)
            literal = bytes([0x4d + alg])
            self.assertEqual(self.charge(literal + bytes([CHECKDATASIG]), args[:3]), 2 + 2 + constant)
            self.assertEqual(self.charge(literal + bytes([CHECKDATASIGVERIFY, ONE]), args[:3]), 3 + 2 + constant + 2)

    def test_formula(self):
        self.assertEqual(r.shrincs_charge(7, 5777, 0), r.SHRINCS_STATELESS)
        self.assertEqual(r.shrincs_charge(8, 5777, 0), r.SHRINCS_STATEFUL + 255 * r.SHRINCS_LEVEL)
        self.assertEqual(r.shrincs_charge(7, 4615, 0), r.SHRINCS_STATEFUL + 255 * r.SHRINCS_LEVEL)
        self.assertEqual(r.shrincs_charge(9, 548, 0), r.SHRINCS_STATEFUL + r.SHRINCS_LEVEL)
        self.assertEqual(r.shrincs_charge(7, 0, 1), r.SHRINCS_STATEFUL + 1)
        self.assertEqual(r.shrincs_charge(7, 8192, 8192), r.SHRINCS_STATELESS + 40)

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
