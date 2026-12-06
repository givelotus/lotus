"""The shared relay-fee vectors are what their generator produces.

vectors/gen_fee_vectors.py builds every transaction, signs it, runs its
scripts in the reference VM and prices it under the approved P05 schedule;
vectors/fee_vectors.json is its committed output. The fees are relay and
wallet policy, not consensus: no block is invalid for what its transactions
paid. This test regenerates the vectors and requires the committed file to
match byte for byte, so a change to the pricing or to the generator shows up
as a diff to review.

    PYTHONPATH=tools/lotus-v2-reference tools/lotus-v2-reference/.venv/bin/python \
        -m unittest tools/lotus-v2-reference/tests/test_fee_vectors.py
"""

import importlib.util
import json
import unittest
from dataclasses import replace
from pathlib import Path

from lotus_v2_reference.vm import decode, static_cost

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

    def instruction_cost(self, script, sizes=(), *, profile=None):
        code = bytes.fromhex(script)
        profile = profile or self.generator.VM
        return static_cost(decode(code, profile), profile, initial_sizes=sizes,
                           script_length=len(code), input_count=0, output_count=0)

    def test_approved_checkdatasig_immediate_selector_prices(self):
        operands = (64, 32, 32)
        for literal, expected in (("00", 210), ("4e", 620), ("4f", 49_400),
                                  ("50", 210), ("51", 49_400), ("4d", 49_400),
                                  ("1001000000000000000000000000000000", 620)):
            with self.subTest(literal=literal):
                self.assertEqual(self.instruction_cost(literal + "bd", operands),
                                 self.instruction_cost(literal) + expected)
        self.assertEqual(self.instruction_cost("bd", operands + (16,)), 49_400)
        # Even after losing stack shape, the immediately preceding push
        # supplies the selector for any execution that can reach the check.
        self.assertEqual(self.instruction_cost("7900bd"),
                         self.instruction_cost("7900") + 210)

        narrow = replace(self.generator.VM, max_element_bytes=95)
        # The loop changes stack height and uses worst-case widths, but the
        # literal selector still prices the check. Header and loop close
        # cost 2 + 2 + 1, and the body costs 2 for ZERO and 210 for the check.
        self.assertEqual(self.instruction_cost("4e6900bd6a", operands, profile=narrow),
                         217)

        custom = replace(narrow, approved_dynamic_pricing=False,
                         opcode_costs={**narrow.opcode_costs, 0xbd: 123})
        self.assertEqual(self.instruction_cost("00bd", operands, profile=custom),
                         self.instruction_cost("00", profile=custom) + 123)

    def test_approved_merkle_prices_and_proof_bounds(self):
        for op, leaf_and_key in (("c0", (32,)), ("c1", (32, 32))):
            for literal, step in (("00", 2), ("4e", 2), ("4f", 2), ("50", 4), ("51", 4)):
                with self.subTest(op=op, literal=literal):
                    self.assertEqual(
                        self.instruction_cost(literal + op, leaf_and_key + (95,)),
                        self.instruction_cost(literal) + 3 + 2 * step)
            self.assertEqual(self.instruction_cost(op, leaf_and_key + (0, 16)), 3)
            self.assertEqual(self.instruction_cost(op, leaf_and_key + (64, 16)), 11)

        self.assertEqual(self.instruction_cost("c0", (32, 8192, 16)), 3 + 64 * 4)
        self.assertEqual(self.instruction_cost("c1", (32, 32, 8192, 16)), 3 + 256 * 4)
        narrow = replace(self.generator.VM, max_element_bytes=95)
        for op in ("c0", "c1"):
            with self.subTest(unknown=op):
                self.assertEqual(self.instruction_cost(op, profile=narrow), 3 + 2 * 4)
                self.assertEqual(self.instruction_cost("00" + op, profile=narrow),
                                 self.instruction_cost("00", profile=narrow) + 3 + 2 * 2)

    def test_approved_byte_price_rounds_the_weighted_sum_once(self):
        # DUP has one 32-byte operand and one 32-byte result, both at 1 cu/KiB.
        self.assertEqual(self.instruction_cost("7a", (32,)), 2)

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
        # C_tx 1,537 and a relay fee of 12,296 atoms at I = 1, E = E_min.
        vectors = {v["name"]: v for v in json.loads(self.text)["vectors"]}
        pay = vectors["keyhash-payment-1in-2out"]
        self.assertEqual(pay["template"], "keyhash")
        self.assertEqual((pay["size_bytes"], pay["cost"]["linear_cost_cu"],
                          pay["cost"]["transaction_cost_cu"]), (287, 1_529, 1_537))
        self.assertEqual(pay["cost"]["invocation_charges_cu"], [256])
        self.assertEqual(pay["recommended_fee_atoms"], "12296")
        self.assertEqual(pay["cu_share"], {"x_up_cu": "6148", "radicand": "37797904",
                                           "linear_atoms": "6148", "cu_share_atoms": "12296"})
        for name in ("keyhash-payment-2in-2out", "keyhash-consolidation-10in-1out",
                     "keyhash-consolidation-100in-1out",
                     "keyhash-payment-1in-2out@I=1/4,E=E_min",
                     "keyhash-payment-1in-2out@I=launch,E=E_min",
                     "keyhash-payment-1in-2out@I=1,E=E_min/2",
                     "keyhash-payment-1in-2out@I=1,E=4E_min"):
            self.assertIn(name, vectors)

    def test_vectors_are_labelled_policy_and_carry_no_block_floor(self):
        data = json.loads(self.text)
        self.assertEqual(data["schema"], "lotus-v2/fee-vectors/2")
        self.assertIn("NOT consensus", data["status"])
        for vector in data["vectors"]:
            with self.subTest(vector=vector["name"]):
                self.assertNotIn("block_alone", vector)
                self.assertNotIn("base_cost_cu", vector)
                self.assertEqual(set(vector["cu_share"]),
                                 {"x_up_cu", "radicand", "linear_atoms", "cu_share_atoms"})
                self.assertEqual(int(vector["cu_share"]["cu_share_atoms"]),
                                 2 * int(vector["cu_share"]["linear_atoms"]))
                self.assertEqual(int(vector["recommended_fee_atoms"]),
                                 max(int(vector["byte_fee"]["byte_fee_atoms"]),
                                     int(vector["token_burn_atoms"])
                                     + int(vector["cu_share"]["cu_share_atoms"])))
                # Consensus asks nothing of the block beyond the fee split.
                block = vector["consensus_block_alone"]
                self.assertEqual(block["required_underclaim_atoms"], "0")
                self.assertEqual(set(block) & {"r_atoms", "q_atoms", "l_tx_atoms", "k_atoms"}, set())


if __name__ == "__main__":
    unittest.main()
