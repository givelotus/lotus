"""The committed issuance vectors are what their generator produces.

The Explorer's supply figures (explorer/stats/supply.go) are tested against the
same file, so its subsidy rule cannot drift from this model's.
"""

import importlib.util
import unittest
from pathlib import Path

VECTORS = Path(__file__).resolve().parent.parent / "vectors"


class IssuanceVectors(unittest.TestCase):
    def test_committed_vectors_are_regenerated_unchanged(self):
        spec = importlib.util.spec_from_file_location("gen_issuance_vectors",
                                                      VECTORS / "gen_issuance_vectors.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual((VECTORS / "issuance_vectors.json").read_text(encoding="utf-8"),
                         module.render(module.build()),
                         "issuance_vectors.json differs from its generator; rerun "
                         "vectors/gen_issuance_vectors.py and review the diff")


if __name__ == "__main__":
    unittest.main()
