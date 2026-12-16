"""MULMOD (0xb5), MODEXP (0xb6) and MODINV (0x87) against the shared vectors
and Python's integer arithmetic."""

from __future__ import annotations

import json
import random
import unittest
from pathlib import Path

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import VMError, evaluate

VECTORS = json.loads((Path(__file__).resolve().parents[1] / "vectors" /
                      "modular_vectors.json").read_text(encoding="utf-8"))


def enc(v: int, width: int = 16) -> bytes:
    return v.to_bytes(width, "little", signed=True)


class ModularTests(unittest.TestCase):
    def setUp(self):
        self.profile = approved_vm_profile()

    def check(self, op, args, expected: bytes):
        push = (bytes([len(expected)]) if len(expected) <= 75
                else b"\x4c" + bytes([len(expected)]) if len(expected) < 253
                else b"\x4c\xfd" + len(expected).to_bytes(2, "little"))
        script = bytes([op]) + push + expected + b"\x91"
        result = evaluate(script, tuple(args), self.profile)
        self.assertTrue(result.success and not result.automatic)

    def test_shared_vectors(self):
        for row in VECTORS["valid"]:
            with self.subTest(row["name"]):
                args = tuple(bytes.fromhex(a) for a in row["args_hex"])
                result = evaluate(bytes.fromhex(row["script_hex"]), args, self.profile)
                self.assertTrue(result.success and not result.automatic)
                self.assertEqual(result.charged_cost, row["static_cost"])
        for row in VECTORS["errors"]:
            with self.subTest(row["name"]):
                args = tuple(bytes.fromhex(a) for a in row["args_hex"])
                with self.assertRaises(VMError):
                    evaluate(bytes.fromhex(row["script_hex"]), args, self.profile)

    def test_semantics(self):
        self.check(0xb5, (enc(-3), enc(5), enc(7)), enc(6))
        self.check(0xb5, (enc(6), enc(7), enc(1000, 32)), enc(42, 32))
        self.check(0xb6, (enc(0), enc(7), enc(0)), enc(1))
        self.check(0xb6, (enc(0), enc(1), enc(0)), enc(0))
        self.check(0xb6, (enc(-2), enc(7), enc(3)), enc(6))
        self.check(0x87, (enc(-3), enc(11)), enc(7))
        for op, args in ((0xb5, (enc(1), enc(1), enc(0))),
                         (0xb6, (enc(2), enc(-7), enc(1))),
                         (0xb6, (enc(2), enc(7), enc(-1))),
                         (0x87, (enc(4), enc(8))),
                         (0x87, (enc(0), enc(7)))):
            # DROP ONE: only the opcode itself can fail.
            with self.subTest(op=op, args=args), self.assertRaises(VMError):
                evaluate(bytes([op, 0x79, 0x4e]), args, self.profile)
        self.check(0x87, (enc(0), enc(1)), enc(0))  # everything is 0 mod 1

    def test_random_against_python(self):
        rng = random.Random(2026)
        for _ in range(600):
            w = rng.choice((16, 32, 48, 64, 128))
            m = rng.randrange(1, 1 << (8 * w - 1))
            a = rng.randrange(-(1 << (8 * w - 1)), 1 << (8 * w - 1))
            b = rng.randrange(-(1 << (8 * w - 1)), 1 << (8 * w - 1))
            e = rng.randrange(0, 1 << 64)
            self.check(0xb5, (enc(a, w), enc(b, w), enc(m, w)), enc(a * b % m, w))
            self.check(0xb6, (enc(a, w), enc(m, w), enc(e, 16)), enc(pow(a, e, m), w))
            try:
                inverse = pow(a, -1, m)
            except ValueError:
                with self.assertRaises(VMError):
                    evaluate(bytes([0x87, 0x79, 0x4e]), (enc(a, w), enc(m, w)),
                             self.profile)
            else:
                self.check(0x87, (enc(a, w), enc(m, w)), enc(inverse, w))


if __name__ == "__main__":
    unittest.main()
