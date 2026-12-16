"""POPCOUNT (0x97) and KECCAK256 (0xb7) against the shared vectors."""

from __future__ import annotations

import hashlib
import json
import random
import unittest
from pathlib import Path

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.keccak import keccak256
from lotus_v2_reference.resources import OpCharge, recommended_opcodes
from lotus_v2_reference.vm import VMError, decode, evaluate
from lotus_v2_reference.vm_cost import static_size_cost

VECTORS = json.loads((Path(__file__).resolve().parents[1] / "vectors" /
                      "popcount_keccak_vectors.json").read_text(encoding="utf-8"))


class PopcountKeccakTests(unittest.TestCase):
    def check_rows(self, rows):
        profile = approved_vm_profile()
        for row in rows:
            with self.subTest(row["name"]):
                script = bytes.fromhex(row["script_hex"])
                args = tuple(bytes.fromhex(a) for a in row["args_hex"])
                result = evaluate(script, args, profile)
                self.assertTrue(result.success and not result.automatic)
                self.assertEqual(result.charged_cost, row["static_cost"])
                charge = static_size_cost(
                    decode(script, profile), profile,
                    initial_sizes=tuple(len(a) for a in args),
                    script_length=len(script), input_count=1, output_count=1)
                self.assertEqual(len(script) + charge.cost, row["static_cost"])

    def test_popcount_vectors(self):
        self.check_rows(VECTORS["popcount"])

    def test_keccak_vectors(self):
        self.check_rows(VECTORS["keccak256"])

    def test_underflow(self):
        for row in VECTORS["errors"]:
            with self.subTest(row["name"]), self.assertRaises(VMError):
                evaluate(bytes.fromhex(row["script_hex"]), (), approved_vm_profile())

    def test_keccak_is_not_sha3(self):
        rng = random.Random(7)
        for n in (0, 1, 135, 136, 137, 500):
            data = bytes(rng.randrange(256) for _ in range(n))
            self.assertNotEqual(keccak256(data), hashlib.sha3_256(data).digest())

    def test_keccak_matches_sha3_sponge_with_keccak_padding(self):
        # hashlib's SHA3-256 shares the permutation; feeding it the same
        # message with SHA3 framing must differ only by padding, so check the
        # reference's permutation against the FIPS 202 vector instead.
        from lotus_v2_reference import keccak as k

        def sha3(data: bytes) -> bytes:
            padded = bytearray(data) + b"\x06"
            while len(padded) % k.RATE_BYTES:
                padded.append(0)
            padded[-1] |= 0x80
            lanes = [[0] * 5 for _ in range(5)]
            for off in range(0, len(padded), k.RATE_BYTES):
                for i in range(k.RATE_BYTES // 8):
                    lanes[i % 5][i // 5] ^= int.from_bytes(padded[off + 8 * i:off + 8 * i + 8], "little")
                k.keccak_f(lanes)
            return b"".join(lanes[i % 5][i // 5].to_bytes(8, "little") for i in range(4))

        rng = random.Random(11)
        for n in (0, 3, 135, 136, 137, 1000):
            data = bytes(rng.randrange(256) for _ in range(n))
            self.assertEqual(sha3(data), hashlib.sha3_256(data).digest())

    def test_schedule(self):
        schedule = recommended_opcodes()
        self.assertEqual(schedule[0xb7], OpCharge(3, 16, 0))
        self.assertNotIn(0x97, schedule)  # default 1 + 1/KiB + 1/KiB


if __name__ == "__main__":
    unittest.main()
