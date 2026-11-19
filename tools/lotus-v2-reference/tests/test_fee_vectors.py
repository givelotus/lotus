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
        # P05's approved-schedule figures for the type-1 payments.
        vectors = {v["name"]: v for v in json.loads(self.text)["vectors"]}
        cost = lambda name: (vectors[name]["cost"]["linear_cost_cu"],  # noqa: E731
                             vectors[name]["cost"]["transaction_cost_cu"])
        self.assertEqual(cost("payment-1in-2out"), (1_447, 1_454))
        self.assertEqual(cost("payment-2in-2out")[1], 2_377)
        self.assertEqual(cost("consolidation-100in-1out"), (91_188, 122_908))
        self.assertEqual(vectors["payment-1in-2out"]["size_bytes"], 251)


if __name__ == "__main__":
    unittest.main()
