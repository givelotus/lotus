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
from dataclasses import replace
from pathlib import Path

from lotus_v2_reference.block import Parent, _complete_ordinary
from lotus_v2_reference.coin import CoinRecord
from lotus_v2_reference.vm import VMError, decode, static_cost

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

    def test_htlc_claim_and_refund_validate_under_block_context(self):
        generator = self.generator
        refund_height = generator.HTLC_REFUND_HEIGHT

        def check(plan, height):
            # The vector plan starts with a zero-valued placeholder for change.
            output = replace(plan.outputs[0], value=4 * generator.XPI)
            transaction = generator.build_signed(plan, [output])
            txid = generator.outpoint(plan.spends[0].label)
            coin = CoinRecord(txid, 0, plan.spends[0].coin, refund_height - 1,
                              generator.COIN_MTP, False, 0)
            parent = Parent(generator.CHAIN_ID, height - 1, generator.COIN_MTP,
                            bytes(32), generator.parent_state(generator.W_G, generator.E_MIN))
            return _complete_ordinary(
                transaction, parent, {(txid, 0): coin}, generator.PROFILE,
                height=height, mtp=generator.COIN_MTP, maturity=100,
                vm_profile=generator.VM, tx_profile=generator.TX_PROFILE,
                block_cap=generator.r.INVOCATION_CAP,
            )

        plans = generator.plans()
        claim, refund = plans["htlc-claim"], plans["htlc-refund"]
        check(claim, refund_height - 1)
        with self.assertRaisesRegex(ValueError, "absolute lock"):
            check(refund, refund_height - 1)
        check(refund, refund_height)

        claim.spends[0].extra = (bytes(32),)
        with self.assertRaisesRegex(VMError, "EQUALVERIFY failed"):
            check(claim, refund_height - 1)
        claim.spends[0].extra = (generator.HTLC_PREIMAGE,)
        claim.spends[0].key = 2
        with self.assertRaisesRegex(VMError, "CHECKSIGVERIFY failed"):
            check(claim, refund_height - 1)
        refund.spends[0].key = 1
        with self.assertRaisesRegex(VMError, "CHECKSIGVERIFY failed"):
            check(refund, refund_height)
        refund.spends[0].key = 2
        refund.lock = ((refund_height - 1) << 8) | 1
        with self.assertRaisesRegex(VMError, "absolute lock unsatisfied"):
            check(refund, refund_height)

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
