"""The shared wallet fee vectors are what their generator produces.

vectors/gen_fee_vectors.py builds every transaction, signs it, runs its
scripts in the reference VM and prices it under the approved P05 schedule;
vectors/fee_vectors.json is its committed output. This test regenerates the
vectors and requires the committed file to match byte for byte, so a change
to a consensus rule or to the generator shows up as a diff to review.

    PYTHONPATH=tools/lotus-v2-reference tools/lotus-v2-reference/.venv/bin/python \
        -m unittest tools/lotus-v2-reference/tests/test_fee_vectors.py
"""

import importlib.util
import json
import unittest
from pathlib import Path

VECTORS = Path(__file__).resolve().parent.parent / "vectors"
GENERATOR = VECTORS / "gen_fee_vectors.py"
OUTPUT = VECTORS / "fee_vectors.json"


def _generator():
    spec = importlib.util.spec_from_file_location("gen_fee_vectors", GENERATOR)
    if spec is None or not GENERATOR.is_file():
        raise FileNotFoundError(f"missing generator {GENERATOR}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FeeVectors(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.generator = _generator()
        cls.text = cls.generator.render(cls.generator.build())

    def test_committed_vectors_are_regenerated_unchanged(self):
        self.assertEqual(OUTPUT.read_text(encoding="utf-8"), self.text,
                         "fee_vectors.json differs from its generator; rerun "
                         "vectors/gen_fee_vectors.py and review the diff")

    def test_spec_worked_examples(self):
        # P05's secondary figures: the bare-key (PUSH32 key CHECKSIG) payments.
        vectors = {v["name"]: v for v in json.loads(self.text)["vectors"]}
        cost = lambda name: (vectors[name]["cost"]["linear_cost_cu"],  # noqa: E731
                             vectors[name]["cost"]["transaction_cost_cu"])
        self.assertEqual(cost("payment-1in-2out"), (1_447, 1_454))
        self.assertEqual(cost("payment-2in-2out")[1], 2_377)
        self.assertEqual(cost("consolidation-100in-1out"), (91_188, 122_908))
        self.assertEqual(vectors["payment-1in-2out"]["size_bytes"], 251)
        self.assertEqual(vectors["payment-1in-2out"]["template"], "bare-key")

    def test_keyhash_standard_payment(self):
        # addresses.md type 1, P05's headline payment: 287 bytes, L 1,529,
        # C_tx 1,537 and 12,298 atoms at I = 1, E = E_min.
        vectors = {v["name"]: v for v in json.loads(self.text)["vectors"]}
        pay = vectors["keyhash-payment-1in-2out"]
        self.assertEqual(pay["template"], "keyhash")
        self.assertEqual((pay["size_bytes"], pay["cost"]["linear_cost_cu"],
                          pay["cost"]["transaction_cost_cu"]), (287, 1_529, 1_537))
        self.assertEqual(pay["cost"]["invocation_charges_cu"], [256])
        self.assertEqual(pay["recommended_fee_atoms"], "12298")
        for name in ("keyhash-payment-2in-2out", "keyhash-consolidation-10in-1out",
                     "keyhash-consolidation-100in-1out",
                     "keyhash-payment-1in-2out@I=1/4,E=E_min",
                     "keyhash-payment-1in-2out@I=launch,E=E_min",
                     "keyhash-payment-1in-2out@I=1,E=E_min/2",
                     "keyhash-payment-1in-2out@I=1,E=4E_min"):
            self.assertIn(name, vectors)


if __name__ == "__main__":
    unittest.main()
