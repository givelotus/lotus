"""CHECKMULTISIG (opcode c4) and its shared vectors.

vectors/gen_checkmultisig_vectors.py writes vectors/checkmultisig_vectors.json
without running this model's evaluator or cost pass: it works out each result
with a short rule of its own and each charge with a closed formula. This test
regenerates the file and requires the committed copy to match byte for byte,
then runs every row through the evaluator and the cost pass. The node's unit
tests read a copy of the same file.

    PYTHONPATH=. python3 -m unittest tests/test_checkmultisig.py
"""

import importlib.util
import json
import unittest
from pathlib import Path

from lotus_v2_reference import resources
from lotus_v2_reference.approved_cost import (
    approved_vm_profile, static_invocation_charges)
from lotus_v2_reference.encoding import Profile, decode_output
from lotus_v2_reference.signing import TxProfile, decode_transaction, signing_message
from lotus_v2_reference.vm import (
    ASSIGNED, MAX_CHECKMULTISIG_KEYS, SigningContext, UnsupportedFeature, VMError,
    branch_leaf_hash, decode, evaluate, number, success_scan)
from lotus_v2_reference.vm_cost import static_size_cost

ROOT = Path(__file__).resolve().parent.parent
VECTORS = ROOT / "vectors"
GENERATOR = VECTORS / "gen_checkmultisig_vectors.py"
OUTPUT = VECTORS / "checkmultisig_vectors.json"
REGISTRY = ROOT.parent.parent / "docs" / "lotus" / "tools" / "opcodes.json"

# The node's launch limits with the approved schedule.
VM = approved_vm_profile(max_script_bytes=10000, max_arguments=65535,
                         max_vm_bytes=65536, max_invocation_cost=1_000_000)
OUTPUT_PROFILE = Profile(4, 6, 227, 8192)


def _generator():
    spec = importlib.util.spec_from_file_location("gen_checkmultisig_vectors",
                                                  GENERATOR)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(script, arguments, messages):
    """Whether one spend invocation with one output is valid."""
    context = SigningContext(branch_leaf_hash(script), messages, "spend", 0, 1)
    try:
        result = evaluate(script, tuple(arguments), VM, input_count=1,
                          output_count=1, signing=context)
    except UnsupportedFeature:
        raise  # a vector must never need something the model lacks
    except VMError:
        return False
    return result.success and not result.automatic


class CheckMultisig(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.generator = _generator()
        cls.text = cls.generator.render(cls.generator.build())
        cls.data = json.loads(cls.text)

    def test_committed_vectors_are_regenerated_unchanged(self):
        self.assertEqual(OUTPUT.read_text(encoding="utf-8"), self.text,
                         "checkmultisig_vectors.json differs from its generator; "
                         "rerun vectors/gen_checkmultisig_vectors.py and review "
                         "the diff")

    def test_allocation(self):
        self.assertIn(0xC4, ASSIGNED)
        self.assertIn(0xC5, ASSIGNED)
        registry = json.loads(REGISTRY.read_text(encoding="utf-8"))["opcodes"]
        entry = [op for op in registry if op["byte"] in ("c4", "c5")]
        self.assertEqual(entry, [{"name": "CHECKMULTISIG", "byte": "c4",
                                  "group": "cryptography"},
                                 {"name": "CHECKMULTISIGVERIFY", "byte": "c5",
                                  "group": "cryptography"}])
        self.assertEqual({int(op["byte"], 16) for op in registry}, set(ASSIGNED))
        self.assertFalse(success_scan(b"\xc4", VM))
        self.assertFalse(success_scan(b"\xc5", VM))
        self.assertEqual(self.data["max_keys"], MAX_CHECKMULTISIG_KEYS)
        self.assertEqual(self.data["signature_price"], resources.SIG_BIP340)
        self.assertEqual(self.data["verify_signature_price"],
                         resources.SIG_BIP340_VERIFY)

    def test_every_vector(self):
        tx_profile = TxProfile(*self.data["tx_profile"])
        chain_id = bytes.fromhex(self.data["chain_id"])
        self.assertGreaterEqual(len(self.data["cases"]), 60)
        for case in self.data["cases"]:
            with self.subTest(case["name"]):
                script = bytes.fromhex(case["script"])
                arguments = [bytes.fromhex(a) for a in case["arguments"]]
                tx = decode_transaction(bytes.fromhex(case["transaction"]), tx_profile)
                witness = tx.inputs[0].witnesses[0]
                self.assertEqual(witness.script, script)
                self.assertEqual(list(witness.arguments), arguments)
                coin = decode_output(bytes.fromhex(case["coin"]), OUTPUT_PROFILE)
                self.assertEqual(coin.branches, (branch_leaf_hash(script),))
                # The messages are those of this transaction and coin.
                messages = {mode: bytes.fromhex(case["messages"][mode])
                            for mode in (0, 1, 2)}
                for mode in (0, 1, 2):
                    self.assertEqual(
                        signing_message(tx, tx_profile, chain_id, (coin,), 0, 0, mode),
                        messages[mode])
                self.assertEqual(_run(script, arguments, messages), case["valid"])
                # The charge: as the size pass computes it for this
                # invocation, and as the transaction is priced before its
                # coins are known.
                sized = static_size_cost(
                    decode(script, VM), VM, initial_sizes=tuple(map(len, arguments)),
                    script_length=len(script), input_count=1, output_count=1).cost
                self.assertEqual(len(script) + sized, case["static_cost"])
                self.assertEqual(static_invocation_charges(tx, VM, OUTPUT_PROFILE),
                                 [case["static_cost"]])
                if case["valid"]:
                    context = SigningContext(branch_leaf_hash(script), messages,
                                             "spend", 0, 1)
                    result = evaluate(script, tuple(arguments), VM, input_count=1,
                                      output_count=1, signing=context)
                    self.assertEqual(result.charged_cost, case["static_cost"])
                    self.assertEqual(result.stack, (number(1),))

    def test_error_names(self):
        g = self.generator
        script = g.multisig_script(g.KEYS[:3], 2)
        messages = g.messages_for(script)
        context = SigningContext(branch_leaf_hash(script), messages, "spend", 0, 1)
        s0, s1, s2 = (g.sign(i, messages) for i in range(3))

        def error(arguments, script=script, context=context):
            with self.assertRaises(VMError) as raised:
                evaluate(script, tuple(arguments), VM, input_count=1,
                         output_count=1, signing=context)
            return str(raised.exception)

        # A signature that does not verify makes CHECKMULTISIG push false.
        self.assertEqual(error([b"\x03", s0, s2]), "unclean final stacks")
        self.assertEqual(error([b"\x05", s2, s0]), "unclean final stacks")
        self.assertEqual(error([b"\x03", s0, bytes(64)]), "unclean final stacks")
        verify = g.multisig_script(g.KEYS[:3], 2, suffix=b"\x4e", opcode=g.VERIFY_OPCODE)
        verify_context = SigningContext(branch_leaf_hash(verify), g.messages_for(verify),
                                        "spend", 0, 1)
        self.assertEqual(error([b"\x03", s0, bytes(64)], verify, verify_context),
                         "CHECKMULTISIGVERIFY false")
        self.assertEqual(error([b"\x07", s0, s1], verify, verify_context),
                         "CHECKMULTISIG bitfield count")
        self.assertEqual(error([b"\x07", s0, s1]), "CHECKMULTISIG bitfield count")
        self.assertEqual(error([b"\x0b", s0, s1]), "CHECKMULTISIG bitfield range")
        self.assertEqual(error([b"\x03\x00", s0, s1]), "CHECKMULTISIG bitfield width")
        self.assertEqual(error([s0, s1]), "stack underflow")
        for m, n in ((0, 3), (4, 3), (2, 0), (1, 65), (-1, 3)):
            counts = (b"".join(g.push(k) for k in g.KEYS[:3]) + g.push(g.num(m))
                      + g.push(g.num(n)) + b"\xc4")
            self.assertEqual(error([b"\x03", s0, s1], counts, None),
                             "CHECKMULTISIG counts")
        wide = g.multisig_script([g.KEYS[0], b"\x02" + g.KEYS[1], g.KEYS[2]], 2)
        self.assertEqual(error([b"\x05", s0, s2], wide, None), "CHECKMULTISIG key width")

    def test_charge_of_every_m_of_n(self):
        g = self.generator
        for n in range(1, MAX_CHECKMULTISIG_KEYS + 1):
            for m in range(1, n + 1):
                script = g.multisig_script(g.KEYS[:n], m)
                sized = static_size_cost(
                    decode(script, VM), VM, initial_sizes=(1,) + (64,) * m,
                    script_length=len(script), input_count=1, output_count=1).cost
                self.assertEqual(len(script) + sized,
                                 len(script) + 2 * (n + 2) + resources.SIG_BIP340 * m)

    def test_cost_function_schedule(self):
        """With a cost function the base is paid once per signature and the
        sized part once, as the node's base/per-byte table does."""
        g = self.generator
        costs = {op: (lambda operands, results: 3 + sum(operands) + sum(results))
                 for op in ASSIGNED}
        from lotus_v2_reference.vm import VMProfile
        profile = VMProfile(10000, 64, 8192, 1000, 1000, 65536, 64, 10**9, 1, costs)
        script = g.multisig_script(g.KEYS[:3], 2)
        sized = static_size_cost(
            decode(script, profile), profile, initial_sizes=(1, 64, 64),
            script_length=len(script), input_count=1, output_count=1).cost
        pushes = 3 * (3 + 32) + 2 * (3 + 16)
        operands = 16 + 16 + 3 * 32 + 2 * 64 + 1
        self.assertEqual(sized, pushes + 2 * 3 + operands + 16)


if __name__ == "__main__":
    unittest.main()
