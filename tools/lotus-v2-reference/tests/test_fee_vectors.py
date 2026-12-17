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
from math import isqrt
from dataclasses import replace
from pathlib import Path

from lotus_v2_reference.monetary import MonetaryState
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
        for literal, expected in (("00", 320), ("4e", 870), ("4f", 49_400),
                                  ("50", 330), ("51", 730), ("52", 1_150), ("53", 2_000),
                                  # 7, 8, 9: SHRINCS, priced by the 64-byte
                                  # signature bound (stateful, depth 0).
                                  ("54", 801), ("55", 801), ("56", 801),
                                  ("57", 49_400),
                                  ("4d", 49_400),
                                  ("1001000000000000000000000000000000", 870)):
            with self.subTest(literal=literal):
                self.assertEqual(self.instruction_cost(literal + "bd", operands),
                                 self.instruction_cost(literal) + expected)
        self.assertEqual(self.instruction_cost("bd", operands + (16,)), 49_400)
        # Even after losing stack shape, the immediately preceding push
        # supplies the selector for any execution that can reach the check.
        self.assertEqual(self.instruction_cost("7900bd"),
                         self.instruction_cost("7900") + 320)

        narrow = replace(self.generator.VM, max_element_bytes=95)
        # The loop changes stack height and uses worst-case widths, but the
        # literal selector still prices the check. Header and loop close
        # cost 2 + 2 + 1, and the body costs 2 for ZERO and 320 for the check.
        self.assertEqual(self.instruction_cost("4e6900bd6a", operands, profile=narrow),
                         327)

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
        self.assertEqual(cost("payment-1in-2out"), (858, 858))
        self.assertEqual(cost("payment-2in-2out")[1], 1_504)
        self.assertEqual(cost("consolidation-100in-1out"), (64_722, 64_722))
        self.assertEqual(vectors["payment-1in-2out"]["size_bytes"], 251)
        self.assertEqual(vectors["payment-1in-2out"]["template"], "bare-key")

    def test_keyhash_standard_payment(self):
        # addresses.md type 1, P05's headline payment: 287 bytes, L 940
        # (2 * 287 + 366), which is its whole cost: there is no size surcharge.
        vectors = {v["name"]: v for v in json.loads(self.text)["vectors"]}
        pay = vectors["keyhash-payment-1in-2out"]
        self.assertEqual(pay["template"], "keyhash")
        self.assertEqual((pay["size_bytes"], pay["cost"]["linear_cost_cu"],
                          pay["cost"]["transaction_cost_cu"]), (287, 940, 940))
        self.assertEqual(pay["cost"]["invocation_charges_cu"], [366])
        self.assertEqual((pay["rate_per_kcu"], pay["relay_fee_atoms"]), ("14800", "13912"))
        for name in ("keyhash-payment-2in-2out", "keyhash-consolidation-10in-1out",
                     "keyhash-consolidation-100in-1out",
                     "keyhash-payment-1in-2out@I=1/4",
                     "keyhash-payment-1in-2out@I=4",
                     "keyhash-payment-1in-2out@I=steady",
                     "keyhash-payment-1in-2out@I=1,F=1/4",
                     "keyhash-payment-1in-2out@I=1,F=1/2",
                     "keyhash-payment-1in-2out@testnet,h=115"):
            self.assertIn(name, vectors)
        # Mainnet block 1 is the calibration point: the default scenario.
        self.assertIn("Mainnet block 1", pay["scenario_description"])
        self.assertEqual(pay["inputs"]["subsidy"], pay["inputs"]["reference_subsidy"])
        # Once the bootstrap is spent, and the public testnet under ASERT (30-minute spacing).
        self.assertEqual(vectors["keyhash-payment-1in-2out@I=steady"]["relay_fee_atoms"],
                         "6118")
        self.assertEqual(vectors["keyhash-payment-1in-2out@I=4"]["relay_fee_atoms"],
                         "27824")
        # After 115 blocks at 30-minute spacing, ASERT eases difficulty just past half of genesis.
        self.assertEqual(vectors["keyhash-payment-1in-2out@testnet,h=115"]["relay_fee_atoms"],
                         "19789")

    def test_vectors_label_what_is_consensus_and_pay_the_block_floor(self):
        data = json.loads(self.text)
        self.assertEqual(data["schema"], "lotus/fee-vectors/11")
        self.assertIn("Consensus: token_burn_atoms", data["status"])
        for vector in data["vectors"]:
            with self.subTest(vector=vector["name"]):
                self.assertNotIn("block_alone", vector)
                self.assertNotIn("base_cost_cu", vector)
                # No byte-fee term and no second rounding: one rate, one product.
                self.assertNotIn("byte_fee", vector)
                self.assertNotIn("cu_share", vector)
                rate, cost = int(vector["rate_per_kcu"]), vector["cost"]["transaction_cost_cu"]
                self.assertEqual(vector["inputs"]["rate_per_kcu"], vector["rate_per_kcu"])
                self.assertEqual(int(vector["cost_fee_atoms"]), (cost * rate + 999) // 1000)
                dust = int(vector["inputs"]["dust_limit_atoms"])
                self.assertEqual(int(vector["token_burn_atoms"]), 2 * dust * vector["token_outputs"])
                floor_rate = int(vector["floor_rate_per_kcu"])
                self.assertEqual(vector["inputs"]["floor_rate_per_kcu"], vector["floor_rate_per_kcu"])
                self.assertEqual(int(vector["floor_fee_atoms"]), (cost * floor_rate + 999) // 1000)
                self.assertEqual(vector["coins_removed"],
                                 max(0, vector["coins_spent"] - vector["coins_created"]))
                discount = min(int(vector["cost_fee_atoms"]) - int(vector["floor_fee_atoms"]),
                               dust * vector["coins_removed"])
                self.assertEqual(int(vector["removal_discount_atoms"]), discount)
                self.assertGreaterEqual(vector["coins_spent"], 1)
                self.assertEqual(int(vector["relay_fee_atoms"]),
                                 int(vector["token_burn_atoms"]) + int(vector["cost_fee_atoms"])
                                 - discount)
                self.assertEqual(vector["fee_paid_atoms"], vector["relay_fee_atoms"])
                # Consensus asks the fee floor of the block the transaction
                # is alone in, recomputed here from the printed integers, and
                # the relay fee covers it.
                block = vector["consensus_block_alone"]
                capacity = 2 * int(block["block_size_limit"])
                numerator = (int(vector["inputs"]["floor_base_per_kcu"]) * capacity**10
                             + 2000 * int(vector["inputs"]["subsidy"]) * cost**9)
                owed = -(-cost * numerator // (1000 * capacity**10))
                self.assertEqual(int(block["fee_floor_atoms"]), owed)
                self.assertGreaterEqual(int(vector["fee_paid_atoms"])
                                        - int(vector["token_burn_atoms"]), owed)
                self.assertEqual(block["required_underclaim_atoms"], "0")
                self.assertEqual(set(block) & {"r_atoms", "q_atoms", "l_tx_atoms", "k_atoms"}, set())

    def test_rate_vectors_pin_the_index_on_every_network(self):
        data = json.loads(self.text)
        self.assertNotIn("relay_index_anchors", data)
        # A broadcast that names no maximum may pay up to 100 times the fee.
        self.assertEqual(data["broadcast_fee_cap_multiple"], 100)
        # The reference subsidy is what block 1 pays, not the profile's index tail.
        self.assertEqual(data["reference_subsidy"], "12413580322265")
        self.assertEqual(int(data["reference_subsidy"]),
                         (42_000_000_000_000 * 10**6 >> data["profile"]["boot_shift"])
                         + int(data["profile"]["genesis_tail"]))
        self.assertEqual(data["profile"]["index_tail"], "7000000000")
        self.assertEqual((data["rent_atoms_per_block"], data["rent_shift"]), (1, 32))
        rates = {row["name"]: row for row in data["rate_vectors"]}
        self.assertEqual({row["network"] for row in rates.values()},
                         {"mainnet", "testnet", "regtest-launch"})

        def indexed(row, amount):
            # Recompute from the printed integers alone.
            radicand = (amount ** 2 * int(row["subsidy"]) * int(row["reference_work"])
                        // int(row["tip_work"]) // int(data["reference_subsidy"]))
            root = isqrt(radicand)
            return radicand, root + (root * root < radicand)

        for row in rates.values():
            with self.subTest(rate=row["name"]):
                state = MonetaryState.from_bytes(bytes.fromhex(row["monetary_state_hex"]))
                self.assertEqual(int(row["reference_work"]),
                                 state.ref_work_acc >> data["profile"]["ref_shift"])
                self.assertEqual(row["reference_subsidy"], data["reference_subsidy"])
                base = max(1, indexed(row, data["profile"]["fee_floor_base_per_kcu"])[1])
                self.assertEqual(int(row["floor_base_per_kcu"]), base)
                capacity = 2 * int(row["block_size_limit"])
                numerator = (base * capacity**10
                             + 2000 * int(row["subsidy"]) * int(row["recent_block_cost"])**9)
                denominator = 1000 * capacity**10
                self.assertEqual(int(row["rate_per_kcu"]), max(1, 4000 * numerator // denominator))
                self.assertEqual(int(row["floor_rate_per_kcu"]), -(-1000 * numerator // denominator))
                self.assertEqual(int(row["dust_limit_atoms"]),
                                 max(1, indexed(row, data["profile"]["dust_limit"])[1]))
                self.assertEqual(int(row["rent_per_block_q32"]), max(1, indexed(row, 1 << 32)[1]))
        # Launch conditions read 1 on every network: 14,800 at block 1.
        self.assertEqual(rates["mainnet-block-1"]["rate_per_kcu"], "14800")
        self.assertEqual(rates["regtest-launch-genesis"]["rate_per_kcu"], "14800")
        self.assertEqual(rates["mainnet-I=4"]["rate_per_kcu"], "29600")
        self.assertEqual(rates["mainnet-steady"]["rate_per_kcu"], "6508")
        self.assertEqual(rates["mainnet-steady"]["floor_rate_per_kcu"], "1627")
        self.assertEqual(rates["testnet-genesis"]["rate_per_kcu"], "14800")
        self.assertEqual(rates["testnet-h=1"]["tip_work"], str(self.generator.TESTNET_GENESIS_WORK))
        self.assertEqual(rates["testnet-h=1"]["rate_per_kcu"], "14800")
        self.assertEqual(rates["testnet-h=115"]["rate_per_kcu"], "21052")
        self.assertEqual(rates["testnet-h=115"]["floor_rate_per_kcu"], "5263")
        self.assertEqual(rates["testnet-h=115"]["dust_limit_atoms"], "14224")
        # Recent blocks half full: 4 * (3,700 + 1000 * 2 S / K / 2^9), and the
        # floor rate a quarter of it, rounded up.
        self.assertEqual((rates["mainnet-F=1/2"]["rate_per_kcu"],
                          rates["mainnet-F=1/2"]["floor_rate_per_kcu"]), ("3045459", "761365"))
        self.assertEqual((rates["mainnet-F=1/4"]["rate_per_kcu"],
                          rates["mainnet-F=1/4"]["floor_rate_per_kcu"]), ("20719", "5180"))
        # Fullness moves the rates and neither the dust limit nor rent.
        self.assertEqual(rates["mainnet-F=1/2"]["dust_limit_atoms"], "10000")
        self.assertEqual(rates["mainnet-F=1/2"]["rent_per_block_q32"], str(1 << 32))
        # Work a hundred times the reference, and the lowest a mainnet state reads.
        self.assertEqual((rates["mainnet-work-x100"]["rate_per_kcu"],
                          rates["mainnet-work-x100"]["dust_limit_atoms"]), ("2060", "1391"))
        self.assertEqual((rates["mainnet-work-max"]["rate_per_kcu"],
                          rates["mainnet-work-max"]["dust_limit_atoms"]), ("244", "164"))

    def test_fee_rule_vectors_round_once(self):
        data = json.loads(self.text)
        rows = data["fee_rule_vectors"]
        for row in rows:
            cost, rate = int(row["transaction_cost_cu"]), int(row["rate_per_kcu"])
            floor_rate = int(row["floor_rate_per_kcu"])
            cost_fee = (cost * rate + 999) // 1000
            dust = int(row["dust_limit_atoms"])
            self.assertEqual(row["coins_removed"], max(0, row["coins_spent"] - row["coins_created"]))
            self.assertEqual(int(row["fee_atoms"]),
                             2 * dust * row["token_outputs"]
                             + max((cost * floor_rate + 999) // 1000,
                                   cost_fee - dust * row["coins_removed"]))
        self.assertTrue(any(row["token_outputs"] for row in rows))
        # The discount for coins removed: none for a transaction that spends
        # no more coins than it creates, taken whole, and stopped by the floor.
        self.assertTrue(any(row["coins_spent"] and not row["coins_removed"]
                            and row["removal_discount_atoms"] == "0" for row in rows))
        self.assertTrue(any(row["coins_removed"] and
                            int(row["removal_discount_atoms"]) == int(row["dust_limit_atoms"]) * row["coins_removed"]
                            for row in rows))
        self.assertTrue(any(0 < int(row["removal_discount_atoms"]) < int(row["dust_limit_atoms"]) * row["coins_removed"]
                            and int(row["fee_atoms"]) == int(row["token_burn_atoms"]) + int(row["floor_fee_atoms"])
                            for row in rows))
        self.assertTrue({"mainnet-block-1", "testnet-h=115", "regtest-launch-h=101",
                         "mainnet-F=3/4"} <= {row["rate_vector"] for row in rows})


    def test_fee_floor_vectors_pin_the_consensus_rule(self):
        data = json.loads(self.text)
        rows = data["fee_floor_vectors"]
        self.assertEqual({row["block_size_limit"] for row in rows},
                         {"32000000", "1000000000", "3400000000"})
        previous = {}
        for row in rows:
            capacity = 2 * int(row["block_size_limit"])
            block_cost = int(row["block_cost_cu"])
            numerator = (int(row["floor_base_per_kcu"]) * capacity**10
                         + 2000 * int(row["subsidy"]) * block_cost**9)
            denominator = 1000 * capacity**10
            self.assertEqual((int(row["numerator"]), int(row["denominator"])),
                             (numerator, denominator))
            self.assertEqual(int(row["floor_rate_per_kcu"]), -(-1000 * numerator // denominator))
            state = MonetaryState.from_bytes(bytes.fromhex(row["monetary_state_hex"]))
            fees = []
            for tx in row["transactions"]:
                cost, fee = int(tx["transaction_cost_cu"]), int(tx["floor_fee_atoms"])
                self.assertEqual(fee, -(-cost * numerator // denominator))
                fees.append(fee)
            self.assertEqual(state.to_bytes().hex(), row["monetary_state_hex"])
            # Rows of one state and limit are in rising block cost: no
            # transaction ever owes less in a fuller block.
            key = (row["rate_vector"], row["block_size_limit"])
            if key in previous:
                self.assertTrue(all(a <= b for a, b in zip(previous[key], fees)))
            previous[key] = fees
        launch = {row["block_cost_cu"]: row for row in rows
                  if row["rate_vector"] == "mainnet-block-1" and row["block_size_limit"] == "32000000"}
        standard = lambda row: row["transactions"][3]
        self.assertEqual(standard(launch["0"]), {"transaction_cost_cu": "830", "floor_fee_atoms": "3071"})
        self.assertEqual(standard(launch["830"])["floor_fee_atoms"], "3072")
        self.assertEqual(standard(launch["16000000"])["floor_fee_atoms"], "4300")
        self.assertEqual(standard(launch["32000000"])["floor_fee_atoms"], "631933")
        self.assertEqual(standard(launch["64000000"])["floor_fee_atoms"], "321980311")


if __name__ == "__main__":
    unittest.main()
