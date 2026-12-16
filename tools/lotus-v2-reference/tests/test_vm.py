"""Fixed P03 boundary vectors for the bounded VM slice."""

import hashlib
import unittest

from lotus_v2_reference.vm import (
    ASSIGNED, VMError, VMProfile, UnsupportedFeature, decode, evaluate,
    number, success_scan,
)


PROFILE = VMProfile(
    max_script_bytes=512, max_arguments=8, max_element_bytes=128,
    max_stack_items=16, max_altstack_items=8, max_vm_bytes=256,
    max_ast_depth=8, max_invocation_cost=100_000,
    structural_byte_cost=1, opcode_costs={op: 1 for op in ASSIGNED},
)
ONE = b"\x01" + bytes(15)
ZERO = bytes(16)


class VMTests(unittest.TestCase):
    def test_success_scan_boundaries_and_ignored_suffix(self):
        # 0x67/0x68 are retired; MULMOD (0x83), TXREADCOUNT/READCOIN (0x85/0x86),
        # SLICE/SPLICE (0x95/0x96), POPCOUNT (0x97), WOTS_PK/TWEAK_MERKLE
        # (0xb5/0xb6), KECCAK256 (0xb7), SMT_ROOT (0xc7), BLS_G1_MSM/
        # BLS_PAIRING_CHECK (0xf7/0xf8), MODEXP (0xf9), MODINV (0xfa) and
        # CHECKSHRINCS/CHECKSHRINCSVERIFY (0xfb/0xfc) are assigned: 245/11.
        self.assertEqual(len(ASSIGNED), 245)
        self.assertEqual(sum(i not in ASSIGNED for i in range(256)), 11)
        self.assertFalse(success_scan(bytes.fromhex("85"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("86"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("84"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("87"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("95"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("96"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("97"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("b7"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("83"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("f9"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("fa"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("82"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("fb"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("fc"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("fd"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("c5"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("c6"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("c7"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("b5"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("b6"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("6d"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("67"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("68"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("66615e4c"), PROFILE))
        result = evaluate(bytes.fromhex("66615e4c"), (), PROFILE)
        self.assertTrue(result.automatic)
        self.assertIsNone(result.stack)
        self.assertEqual(result.charged_cost, 4)
        self.assertTrue(success_scan(bytes.fromhex("614e635e64"), PROFILE))
        self.assertFalse(success_scan(bytes.fromhex("015e4e91"), PROFILE))
        with self.assertRaises(VMError):
            success_scan(bytes.fromhex("4c015e4e91"), PROFILE)

    def test_ext2_prefix_is_two_byte_success(self):
        # ff <ext_op> is OP_SUCCESS_EXT_N for every selector; the suffix is ignored.
        for script in ("ff00", "ffff", "ff6c", "4e61ff4c", "ff4cfd"):
            with self.subTest(script=script):
                self.assertTrue(success_scan(bytes.fromhex(script), PROFILE))
        result = evaluate(bytes.fromhex("ff00"), (), PROFILE)
        self.assertTrue(result.automatic)
        self.assertEqual(result.charged_cost, 2)
        # A selector inside push data is not an instruction.
        self.assertFalse(success_scan(bytes.fromhex("01ff4e"), PROFILE))
        # A trailing prefix without its selector is malformed framing.
        for script in ("ff", "4eff"):
            with self.subTest(script=script), self.assertRaisesRegex(VMError, "truncated EXT2"):
                success_scan(bytes.fromhex(script), PROFILE)

    def test_emitlog_rejects_on_chain_wherever_the_scan_reaches_it(self):
        # In an executed position, a skipped arm, and after RETURN.
        for script in ("6c", "4e6c", "00616c634e64", "666c"):
            with self.subTest(script=script), self.assertRaisesRegex(VMError, "EMITLOG"):
                evaluate(bytes.fromhex(script), (), PROFILE)
        # Push data is not an instruction, and an earlier success byte wins.
        self.assertFalse(success_scan(bytes.fromhex("016c"), PROFILE))
        self.assertTrue(success_scan(bytes.fromhex("5e6c"), PROFILE))

    def test_malformed_before_success_rejects_after_success_ignored(self):
        for script in (bytes.fromhex("0244"), bytes.fromhex("4cfd01005e"),
                       bytes.fromhex("4c015e5e"), bytes.fromhex("4cfd")):
            with self.subTest(script=script.hex()), self.assertRaises(VMError):
                success_scan(script, PROFILE)
        self.assertTrue(success_scan(bytes.fromhex("5e4cfd"), PROFILE))
        self.assertTrue(evaluate(bytes.fromhex("5e4cfd"), (), PROFILE).automatic)

    def test_structured_decode_rejects_skipped_malformed_regions(self):
        for script in (bytes.fromhex("004e614e634c02ff64"),
                       bytes.fromhex("0064"), bytes.fromhex("616a64"),
                       bytes.fromhex("c96961c969646a"), bytes.fromhex("c969c969c9696a6a6a")):
            with self.subTest(script=script.hex()), self.assertRaises(VMError):
                decode(script, PROFILE)
        # Runtime underflow in a skipped arm does not occur.
        self.assertFalse(evaluate(bytes.fromhex("006179634e64"), (), PROFILE).automatic)

    def test_boolean_and_arithmetic_boundaries(self):
        self.assertEqual(evaluate(bytes.fromhex("4d4e9e00a6"), (), PROFILE).stack, (ONE,))
        self.assertEqual(evaluate(bytes.fromhex("4d4fa10091"), (), PROFILE).stack, (ONE,))
        self.assertEqual(evaluate(bytes.fromhex("4d4fa24d91"), (), PROFILE).stack, (ONE,))
        for script, args in (
            (bytes.fromhex("61"), (number(2),)),
            (bytes.fromhex("65"), (number(-1),)),
            (bytes.fromhex("98"), (number(2**127-1),)),
            (bytes.fromhex("9a"), (number(-(2**127)),)),
            (bytes.fromhex("a1"), (number(-(2**127)), number(-1))),
            (bytes.fromhex("a2"), (number(1), ZERO)),
            (bytes.fromhex("a4"), (number(2), ONE)),
        ):
            with self.subTest(script=script.hex()), self.assertRaises(VMError):
                evaluate(script, args, PROFILE)
        with self.assertRaises(VMError):
            evaluate(bytes.fromhex("4e4e"), (), PROFILE)

    def test_limits_and_preexecution_charge(self):
        with self.assertRaises(VMError):
            evaluate(bytes.fromhex("4e7a91"), (), VMProfile(
                512, 8, 128, 1, 8, 256, 8, 100000, 1,
                {op: 1 for op in ASSIGNED}))
        with self.assertRaises(VMError):
            evaluate(bytes.fromhex("4e"), (), VMProfile(
                512, 8, 128, 16, 8, 256, 8, 1, 1,
                {op: 1 for op in ASSIGNED}))
        with self.assertRaisesRegex(VMError, "stack underflow"):
            evaluate(bytes.fromhex("bd"), (), PROFILE)
        with self.assertRaises(UnsupportedFeature):
            evaluate(bytes.fromhex("4e"), (), VMProfile(
                512, 8, 128, 16, 8, 256, 8, 100000, 1, {}))

    def test_bounded_loops_break_and_hash(self):
        self.assertEqual(evaluate(bytes.fromhex("00696a4e"), (), PROFILE).stack, (ONE,))
        self.assertEqual(evaluate(bytes.fromhex("4e69614e6b646a4e"), (), PROFILE).stack, (ONE,))
        self.assertEqual(evaluate(bytes.fromhex("c96979c969794f6b6a666a4e"), (), PROFILE, input_count=1).stack, (ONE,))
        with self.assertRaises(VMError):
            evaluate(bytes.fromhex("4e6b"), (), PROFILE)
        digest = hashlib.sha256(b"abc").digest()
        self.assertEqual(evaluate(bytes.fromhex("03616263b820") + digest + bytes.fromhex("91"), (), PROFILE).stack, (ONE,))

    def test_transaction_counts_are_capped_at_256(self):
        # C06 caps inputs and outputs at 256, so one loop covers either set.
        self.assertTrue(evaluate(bytes.fromhex("c969796a4e"), (), PROFILE, input_count=256).success)
        self.assertTrue(evaluate(bytes.fromhex("ca69796a4e"), (), PROFILE, output_count=256).success)
        with self.assertRaisesRegex(VMError, "invalid transaction counts"):
            evaluate(bytes.fromhex("c969796a4e"), (), PROFILE, input_count=257)
        with self.assertRaisesRegex(VMError, "invalid transaction counts"):
            evaluate(bytes.fromhex("ca69796a4e"), (), PROFILE, output_count=257)

    def test_cond_break_exits_only_on_true_and_checks_depth_first(self):
        # ZERO THREE ENUMERATE [DROP ONE ADD <cond> ONE COND_BREAK] ENDENUMERATE <n> NUMEQUAL:
        # the accumulator counts iterations run.
        exits = "00506979" "4e9e" "4e4e6d" "6a" "4ea6"
        self.assertEqual(evaluate(bytes.fromhex(exits), (), PROFILE).stack, (ONE,))
        falls_through = "00506979" "4e9e" "004e6d" "6a" "50a6"
        self.assertEqual(evaluate(bytes.fromhex(falls_through), (), PROFILE).stack, (ONE,))
        # Depth 2 leaves both loops after one inner iteration; without it the count is 4.
        nested = "004f6979" "4f6979" "4e9e" "4e4f6d" "6a6a" "4ea6"
        self.assertEqual(evaluate(bytes.fromhex(nested), (), PROFILE).stack, (ONE,))
        # A bad depth errors even when the condition is false.
        with self.assertRaisesRegex(VMError, "COND_BREAK depth"):
            evaluate(bytes.fromhex("4e6979004f6d6a4e"), (), PROFILE)
        with self.assertRaisesRegex(VMError, "COND_BREAK depth"):
            evaluate(bytes.fromhex("004e6d4e"), (), PROFILE)
        # The condition must be a canonical Boolean.
        with self.assertRaisesRegex(VMError, "noncanonical Boolean"):
            evaluate(bytes.fromhex("4e69794f4e6d6a4e"), (), PROFILE)
        # In a skipped arm it does not execute.
        self.assertEqual(evaluate(bytes.fromhex("0061004e6d634e64"), (), PROFILE).stack, (ONE,))

    def test_push_framing_and_stack_operations(self):
        self.assertEqual(evaluate(bytes.fromhex("4c004c00914e91"), (), PROFILE).stack, (ONE,))
        self.assertEqual(evaluate(bytes.fromhex("036162630164888c51a68079"), (), PROFILE).stack, (ONE,))
        self.assertEqual(evaluate(bytes.fromhex("4e7a91"), (), PROFILE).stack, (ONE,))
        for script in (bytes.fromhex("4cfd4c00"), bytes.fromhex("4c4b") + b"a" * 75,
                       bytes.fromhex("4cfd4c00") + b"a" * 76):
            with self.subTest(script=script[:4].hex()), self.assertRaises(VMError):
                success_scan(script, PROFILE)
        long_push = bytes.fromhex("4c4c") + b"a" * 76
        self.assertFalse(success_scan(long_push, PROFILE))

    def test_static_charge_covers_unexecuted_arm_and_loop_bound(self):
        result = evaluate(bytes.fromhex("00614e634e64"), (), PROFILE)
        self.assertEqual(result.charged_cost, 6 + 5)
        # A literal bound is charged at that literal.
        result = evaluate(bytes.fromhex("00696a4e"), (), PROFILE)
        self.assertEqual(result.charged_cost, 4 + 1 + 1 + 0 + 1)
        # A bound the syntax doesn't fix is charged at 256.
        result = evaluate(bytes.fromhex("007a79696a4e"), (), PROFILE)
        self.assertEqual(result.charged_cost, 6 + 1 + 1 + 1 + 1 + 256 + 1)
        # TXINPUTCOUNT ENUMERATE is charged at the input count.
        result = evaluate(bytes.fromhex("c969796a4e"), (), PROFILE, input_count=3)
        self.assertEqual(result.charged_cost, 5 + 1 + 1 + 3 * (1 + 1) + 1)

    def test_bigint_arithmetic_and_zero_padding(self):
        wide_profile = VMProfile(
            max_script_bytes=8192, max_arguments=8, max_element_bytes=2048,
            max_stack_items=16, max_altstack_items=8, max_vm_bytes=16384,
            max_ast_depth=8, max_invocation_cost=10_000_000,
            structural_byte_cost=1, opcode_costs={op: 1 for op in ASSIGNED},
        )
        # 1024-byte signed arithmetic (ADD, SUB, MUL, DIV, MOD, SQRT, LOG)
        a_val = (1 << 8000) + 123456789
        b_val = (1 << 4000) + 7
        a_bytes = a_val.to_bytes(1024, "little", signed=True)
        b_bytes = b_val.to_bytes(512, "little", signed=True)
        q, r = divmod(a_val, b_val)
        self.assertEqual(
            evaluate(bytes.fromhex("a14cfd0004") + q.to_bytes(1024, "little", signed=True) + bytes.fromhex("924e"),
                     (a_bytes, b_bytes), wide_profile).stack,
            (ONE,)
        )
        self.assertEqual(
            evaluate(bytes.fromhex("a24cfd0004") + r.to_bytes(1024, "little", signed=True) + bytes.fromhex("924e"),
                     (a_bytes, b_bytes), wide_profile).stack,
            (ONE,)
        )
        # Mismatched length zero-padding on AND, OR, XOR, ADDCARRY, SUBCARRY, MUL128_WIDE
        self.assertEqual(
            evaluate(bytes.fromhex("8e025500924e"), (b"\xff", b"\x55\xaa"), wide_profile).stack,
            (ONE,)
        )
        self.assertEqual(
            evaluate(bytes.fromhex("b07910") + number(0x202) + bytes.fromhex("924e"),
                     (b"\x01", b"\x00\x02", number(1)), wide_profile).stack,
            (ONE,)
        )
        with self.assertRaises(VMError):
            evaluate(bytes.fromhex("98"), (bytes(1025),), wide_profile)


if __name__ == "__main__":
    unittest.main()
