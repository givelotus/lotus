"""L(tx) on the launch networks: bytes and scripts, from the transaction alone."""

import unittest

from lotus_v2_reference import approved_cost as ac
from lotus_v2_reference import resources as r
from lotus_v2_reference.encoding import Output, Profile as OutputProfile
from lotus_v2_reference.signing import Input, Transaction, TxProfile, Witness, encode_transaction

OUTPUT_PROFILE = OutputProfile(16, 16, 844, 8192)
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
    def test_standard_payment(self):
        tx = spend(KEYHASH)
        self.assertEqual(len(encode_transaction(tx, TX_PROFILE)), 287)
        self.assertEqual(cost(tx), ([256], 2 * 287 + 256))

    def test_coinbase_pays_for_its_bytes_only(self):
        out = Output(0, 1000, None, (bytes([7]) * 32,), ((0,),))
        cb = Transaction(0, (Input(bytes(32), 9, 0xFFFFFFFF, 2),), (out,))
        self.assertEqual(cost(cb), ([0], 2 * len(encode_transaction(cb, TX_PROFILE))))

    def test_empty_script_is_one_signature_check(self):
        # The form that spends a legacy pay-to-key-hash coin.
        tx = spend(b"", (bytes(64), bytes(33)))
        charges, linear = cost(tx)
        self.assertEqual(charges, [r.SIG_BIP340])
        self.assertEqual(linear, 2 * len(encode_transaction(tx, TX_PROFILE)) + 210)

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
