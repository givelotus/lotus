"""CHECKDATAMULTISIG (fd) and CHECKDATAMULTISIGVERIFY (fe) and their shared
vectors.

vectors/gen_data_multisig_vectors.py writes vectors/data_multisig_vectors.json
from a rule of its own and a closed charge formula, and checks both against
this model. This test regenerates the file and requires the committed copy to
match byte for byte, then runs every row through the evaluator and the cost
pass under the node's launch limits. The node's differential_data_multisig.py
runs the same rows through the native VM.

    PYTHONPATH=. python3 -m unittest tests/test_data_multisig.py
"""

import importlib.util
import json
import unittest
from pathlib import Path

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import ASSIGNED, VMError, decode, evaluate, number, success_scan
from lotus_v2_reference.vm_cost import static_size_cost

ROOT = Path(__file__).resolve().parent.parent
GENERATOR = ROOT / "vectors" / "gen_data_multisig_vectors.py"
OUTPUT = ROOT / "vectors" / "data_multisig_vectors.json"

# The node's launch limits with the approved schedule, and the same with the
# runner's cap of 10,000,000.
LAUNCH = approved_vm_profile(max_script_bytes=10000, max_arguments=65535,
                             max_vm_bytes=65536, max_invocation_cost=1_000_000)
WIDE = approved_vm_profile(max_script_bytes=10000, max_arguments=65535,
                           max_vm_bytes=65536, max_invocation_cost=10_000_000)


def _generator():
    spec = importlib.util.spec_from_file_location("gen_data_multisig_vectors", GENERATOR)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(script: bytes, args, profile):
    try:
        result = evaluate(script, tuple(args), profile)
    except VMError as exc:
        return None, str(exc)
    return result, None


class DataMultisig(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.generator = _generator()
        cls.data = cls.generator.build()
        cls.text = json.dumps(cls.data, indent=1) + "\n"

    def test_committed_vectors_are_regenerated_unchanged(self):
        self.assertEqual(OUTPUT.read_text(encoding="utf-8"), self.text,
                         "data_multisig_vectors.json differs from its generator")

    def test_allocation(self):
        self.assertIn(0xFD, ASSIGNED)
        self.assertIn(0xFE, ASSIGNED)
        self.assertFalse(success_scan(bytes([0xFD]), LAUNCH))
        self.assertTrue(success_scan(bytes([0x87]), LAUNCH))

    def test_every_vector(self):
        rows = self.data["rows"]
        self.assertGreaterEqual(len(rows), 150)
        algorithms = {row["algorithm"] for row in rows}
        self.assertEqual(algorithms & set(range(10)), set(range(10)))
        for row in rows:
            with self.subTest(row["name"]):
                script = bytes.fromhex(row["script_hex"])
                args = [bytes.fromhex(a) for a in row["args_hex"]]
                result, _ = _run(script, args, WIDE)
                ok = result is not None and result.success and not result.automatic
                self.assertEqual(ok, row["succeeds"])
                charge = static_size_cost(decode(script, WIDE), WIDE,
                                          initial_sizes=tuple(map(len, args)),
                                          script_length=len(script),
                                          input_count=1, output_count=1)
                self.assertEqual(len(script) + charge.cost, row["static_cost"])
                if ok:
                    self.assertEqual(result.charged_cost, row["static_cost"])
                    self.assertEqual(tuple(result.stack), (number(1),))
                # Under the node's cap only the nonconstant algorithm is
                # priced out.
                launch, _ = _run(script, args, LAUNCH)
                launch_ok = launch is not None and launch.success
                self.assertEqual(launch_ok, ok and row["static_cost"] <= 1_000_000)

    def test_nonconstant_algorithm_exceeds_the_cap(self):
        row = next(r for r in self.data["rows"]
                   if r["name"].startswith("algorithm not a constant (CHECKDATAMULTISIG)"))
        self.assertGreater(row["static_cost"], 1_000_000)
        self.assertTrue(row["succeeds"])

    def test_error_names(self):
        rows = {r["name"]: r for r in self.data["rows"]}
        expected = {
            "m = 0 (CHECKDATAMULTISIG)": "CHECKDATAMULTISIG counts",
            "algorithm 10 (CHECKDATAMULTISIG)": "CHECKDATAMULTISIG algorithm",
            "P-256 keys under algorithm 7 (CHECKDATAMULTISIG)": "CHECKDATAMULTISIG key width",
            "SHRINCS 2-of-3, selected key of the wrong size (CHECKDATAMULTISIG)":
                "CHECKDATAMULTISIG key width",
            "SHRINCS 2-of-3, signed under a nonempty context (CHECKDATAMULTISIGVERIFY)":
                "CHECKDATAMULTISIGVERIFY false",
            "message of 31 bytes (CHECKDATAMULTISIG)": "CHECKDATAMULTISIG message width",
            "bitfield empty (CHECKDATAMULTISIG)": "CHECKDATAMULTISIG bitfield width",
            "bit beyond n (CHECKDATAMULTISIG)": "CHECKDATAMULTISIG bitfield range",
            "popcount below m (CHECKDATAMULTISIG)": "CHECKDATAMULTISIG bitfield count",
            "P-256 2-of-3, unselected key of the wrong size (CHECKDATAMULTISIG)":
                "CHECKDATAMULTISIG key width",
            "P-256 2-of-3, selected key malformed (CHECKDATAMULTISIG)":
                "CHECKDATASIG key encoding",
            "secp256k1 ECDSA 2-of-3, signatures swapped (CHECKDATAMULTISIGVERIFY)":
                "CHECKDATAMULTISIGVERIFY false",
        }
        for name, error in expected.items():
            with self.subTest(name):
                row = rows[name]
                _, got = _run(bytes.fromhex(row["script_hex"]),
                              [bytes.fromhex(a) for a in row["args_hex"]], WIDE)
                self.assertEqual(got, error)


if __name__ == "__main__":
    unittest.main()
