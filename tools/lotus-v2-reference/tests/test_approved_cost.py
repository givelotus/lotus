"""L(tx) on the launch networks: bytes and scripts, from the transaction alone."""

import unittest
from dataclasses import replace

from lotus_v2_reference import approved_cost as ac
from lotus_v2_reference import resources as r
from lotus_v2_reference.encoding import Output, Profile as OutputProfile
from lotus_v2_reference.signing import Input, Transaction, TxProfile, Witness, encode_transaction
from lotus_v2_reference.vm import VMError, evaluate

OUTPUT_PROFILE = OutputProfile(4, 6, 227, 8192)
TX_PROFILE = TxProfile(256, 256, 256, 8192, 64, 8192, 64)
VM = ac.approved_vm_profile()
KEYHASH = bytes.fromhex("7aba20") + bytes(32) + bytes.fromhex("92bb")


def spend(script: bytes, arguments=(bytes(64), bytes(32))) -> Transaction:
    out = Output(0, 1000, None, (bytes([7]) * 32,), ((0,),))
    return Transaction(0, (Input(bytes([5]) * 32, 0, 0xFFFFFFFF, 1, 0,
                                 (Witness(script, (), tuple(arguments)),)),), (out, out))


def cost(tx: Transaction) -> tuple[list[int], int]:
    charges = ac.static_invocation_charges(tx, VM, OUTPUT_PROFILE)
    return charges, ac.transaction_linear_cost(tx, TX_PROFILE, charges)


class LaunchCost(unittest.TestCase):
    def test_approved_invocation_limits(self):
        self.assertEqual((VM.max_script_bytes, VM.max_arguments, VM.max_vm_bytes),
                         (10000, 65535, 65536))
        script = b"\x60" * 8499 + b"\x4e"
        self.assertEqual(ac.static_invocation_charges(spend(script, ()), VM, OUTPUT_PROFILE),
                         [17001])
        with self.assertRaisesRegex(VMError, "initial stack exceeds bounds"):
            evaluate(b"\x79" * 9 + b"\x4e", (bytes(8192),) * 9, VM)

    def test_unchargeable_initial_stack_pays_only_script_bytes(self):
        for flags, args in ((1, (b"",) * 1001), (3, (b"",) * 1000), (1, (bytes(8193),))):
            with self.subTest(flags=flags, count=len(args)):
                tx = spend(b"\x4e", args)
                tx = replace(tx, inputs=(replace(tx.inputs[0], flags=flags),))
                self.assertEqual(ac.static_invocation_charges(tx, VM, OUTPUT_PROFILE), [1])

    def test_argument_byte_limit_before_static_charging(self):
        args = (bytes(8192),) * 8
        for extra, charge in ((b"", 3), (b"x", 1)):
            tx = spend(b"\x4e", args + (extra,))
            self.assertEqual(ac.static_invocation_charges(tx, VM, OUTPUT_PROFILE), [charge])

    def test_mint_delta_counts_toward_initial_stack_bytes(self):
        for total, expected in ((65520, 2), (65521, 1)):
            tx = spend(b"\x60", (bytes(8192),) * 7 + (bytes(total - 7 * 8192),))
            mint = replace(tx.inputs[0], flags=3)
            tx = replace(tx, inputs=(mint,))
            self.assertEqual(ac.static_invocation_charges(tx, VM, OUTPUT_PROFILE), [expected])

    def test_standard_payment(self):
        tx = spend(KEYHASH)
        self.assertEqual(len(encode_transaction(tx, TX_PROFILE)), 287)
        self.assertEqual(cost(tx), ([366], 2 * 287 + 366))

    def test_coinbase_pays_for_its_bytes_only(self):
        out = Output(0, 1000, None, (bytes([7]) * 32,), ((0,),))
        cb = Transaction(0, (Input(bytes(32), 9, 0xFFFFFFFF, 2),), (out,))
        self.assertEqual(cost(cb), ([0], 2 * len(encode_transaction(cb, TX_PROFILE))))

    def test_empty_script_is_one_signature_check(self):
        # The form that spends a legacy pay-to-key-hash coin.
        tx = spend(b"", (bytes(64), bytes(33)))
        charges, linear = cost(tx)
        self.assertEqual(charges, [r.SIG_BIP340])
        self.assertEqual(linear, 2 * len(encode_transaction(tx, TX_PROFILE)) + 320)

    def test_unchargeable_script_pays_its_bytes(self):
        # A truncated push, and EMITLOG (never valid on chain): neither is a
        # script the VM will run, so each is charged one cu per byte.
        for script in (bytes.fromhex("20aabb"), bytes.fromhex("6c")):
            with self.subTest(script=script.hex()):
                self.assertEqual(cost(spend(script))[0], [len(script)])
        # So is a script whose charge is over the per-invocation cap.
        tight = ac.approved_vm_profile(max_invocation_cost=100)
        self.assertEqual(ac.static_invocation_charges(spend(KEYHASH), tight, OUTPUT_PROFILE),
                         [len(KEYHASH)])

    def test_coin_reads_are_bounded_without_the_coin(self):
        # UTXOOUTPUT of input 0, dropped: priced at the element limit, from
        # the script alone.
        script = bytes.fromhex("00dc75")
        charges, _ = cost(spend(script, ()))
        again, _ = cost(spend(script, ()))
        self.assertEqual(charges, again)
        self.assertGreater(charges[0], len(script))


if __name__ == "__main__":
    unittest.main()
