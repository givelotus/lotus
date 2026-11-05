"""Later P03 registry opcodes: hand-derived vectors."""

import unittest

from lotus_v2_reference.encoding import Output, Profile as OutputProfile
from lotus_v2_reference.vm import (ASSIGNED, UnsupportedFeature, VMError, VMProfile,
                                   evaluate, number)
from lotus_v2_reference.signing import Input, Transaction, Witness
from lotus_v2_reference.vm_context import InputView, InvocationContext


A, B, C = (bytes([n]) * 32 for n in (0xa1, 0xb2, 0xc3))
TOKEN = bytes([0x44]) * 32
PROFILE = VMProfile(512, 8, 128, 32, 8, 1024, 8, 100_000, 1, {op: 1 for op in ASSIGNED})
OUTPUTS = OutputProfile(16, 16, 812, 8192)


def spend_context(*, path=1, branch=2, coins=None, outputs=()):
    # Coin 0: branches A B C, paths (0) and (1, 2). Coin 1: a token coin.
    coins = coins or (Output(0, 500, None, (A, B, C), ((0,), (1, 2))),
                      Output(1, 70, TOKEN, (A,), ((0,),)))
    root = coins[0].branches[branch]
    return InvocationContext(tuple(InputView(1, coin) for coin in coins), tuple(outputs),
                             "spend", 0, root, OUTPUTS, path, branch)


def mint_context(outputs=(Output(1, 9, TOKEN, (A,), ((0,),)),)):
    return InvocationContext((InputView(1, Output(0, 500, None, (A,), ((0,),))),
                              InputView(3, None, TOKEN)), tuple(outputs),
                             "mint", 1, TOKEN, OUTPUTS, None, None, 9)


def run(script, ctx, args=()):
    # Mint invocations start with the minted delta on top; consume it first.
    prefix = "79" if ctx.invocation_kind == "mint" else ""
    result = evaluate(bytes.fromhex(prefix + script), args, PROFILE, invocation=ctx)
    assert not result.automatic, "test script hit a success byte"
    return result


class LaterOpcodeTests(unittest.TestCase):
    def test_utxoflags_reads_the_resolved_coin(self):
        # 00 UTXOFLAGS -> 0 (native), 4e UTXOFLAGS -> 1 (HAS_TOKEN).
        self.assertTrue(run("00de00a6654ede4ea6", spend_context()).success)
        with self.assertRaisesRegex(VMError, "input index out of range"):
            run("4fde", spend_context())  # input 2 does not exist
        with self.assertRaisesRegex(VMError, "UTXO read at mint"):
            run("4ede", mint_context())  # a mint input resolves no coin

    def test_active_branch_index(self):
        # Branch 2 (C) on path (1, 2).
        self.assertTrue(run("f54fa6", spend_context(path=1, branch=2)).success)
        self.assertTrue(run("f500a6", spend_context(path=0, branch=0)).success)
        self.assertTrue(run("f54da6", mint_context()).success)

    def test_active_witness_index(self):
        # Branch 2 is the second entry of path (1, 2); branch 1 the first.
        self.assertTrue(run("f64ea6", spend_context(path=1, branch=2)).success)
        self.assertTrue(run("f600a6", spend_context(path=1, branch=1)).success)
        self.assertTrue(run("f600a6", spend_context(path=0, branch=0)).success)
        with self.assertRaises(UnsupportedFeature):
            run("f6", mint_context())


    def test_txtokenbalance_sums_spent_coins_and_all_outputs(self):
        outputs = (Output(0, 120, None, (A,), ((0,),)),
                   Output(2, 30, None, (B,), ()),          # native burn counts as output
                   Output(1, 50, TOKEN, (A,), ((0,),)))

        def balance(asset, total_in, total_out):
            # asset TXTOKENBALANCE <out> NUMEQUALVERIFY <in> NUMEQUAL
            return (b"\x20" + asset + b"\xec" + b"\x10" + number(total_out) + b"\xa6\x65" +
                    b"\x10" + number(total_in) + b"\xa6")

        ctx = spend_context(outputs=outputs)
        # Native: coin 0 holds 500; outputs 120 + 30.
        self.assertTrue(evaluate(balance(bytes(32), 500, 150), (), PROFILE, invocation=ctx).success)
        # Token: coin 1 holds 70; one 50 output.
        self.assertTrue(evaluate(balance(TOKEN, 70, 50), (), PROFILE, invocation=ctx).success)
        # An asset nobody holds.
        self.assertTrue(evaluate(balance(C, 0, 0), (), PROFILE, invocation=ctx).success)
        # The mint input contributes nothing; its 9 minted units are output only.
        mint = b"\x79" + balance(TOKEN, 0, 9)
        self.assertTrue(evaluate(mint, (), PROFILE, invocation=mint_context()).success)
        with self.assertRaisesRegex(VMError, "32 bytes"):
            evaluate(b"\x1f" + bytes(31) + b"\xec", (), PROFILE, invocation=ctx)


    def test_inputwitnessarg_reads_any_inputs_arguments(self):
        # Input 0 spends path (1, 2): two witnesses. Input 1 spends path (0): one.
        tx = Transaction(0, (
            Input(bytes(32), 0, 0xffffffff, 1, 1, (Witness(b"\x4e", (), (b"aa",)),
                                                    Witness(b"\x4e", (), (b"b0", b"b1")))),
            Input(bytes(32), 1, 0xffffffff, 1, 0, (Witness(b"\x4e", (), (b"cc",)),))), ())
        base = spend_context()
        ctx = InvocationContext(base.inputs, base.outputs, "spend", 0, base.branch_root,
                                OUTPUTS, 1, 2, transaction=tx)

        def read(i, w, a, expected):
            # i w a INPUTWITNESSARG <expected> EQUAL
            return evaluate(b"\x10" + number(i) + b"\x10" + number(w) + b"\x10" + number(a) +
                            b"\xdf" + bytes([len(expected)]) + expected + b"\x91",
                            (), PROFILE, invocation=ctx)

        self.assertTrue(read(0, 1, 1, b"b1").success)
        self.assertTrue(read(0, 0, 0, b"aa").success)
        self.assertTrue(read(1, 0, 0, b"cc").success)
        for (i, w, a), message in (((2, 0, 0), "input index"), ((1, 1, 0), "witness index"),
                                   ((0, 1, 2), "argument index")):
            with self.subTest(i=i, w=w, a=a), self.assertRaisesRegex(VMError, message):
                read(i, w, a, b"x")
        with self.assertRaises(UnsupportedFeature):
            evaluate(b"\x00\x00\x00\xdf", (), PROFILE, invocation=base)


    def test_state_roots_and_stateverify(self):
        state, other = b"\x55" * 32, b"\x66" * 32
        coins = (Output(4, 500, None, (A, B, C), ((0,), (1, 2)), state),
                 Output(1, 70, TOKEN, (A,), ((0,),)))
        outputs = (Output(0, 1, None, (A,), ((0,),)), Output(5, 2, TOKEN, (A,), ((0,),), other))
        ctx = spend_context(coins=coins, outputs=outputs)
        push = lambda value: bytes([len(value)]) + value

        def ok(script):
            return evaluate(script, (), PROFILE, invocation=ctx).success

        # UTXOSTATEROOT: the root, or zeros without HAS_STATE.
        self.assertTrue(ok(b"\x00\xee" + push(state) + b"\x91"))
        self.assertTrue(ok(b"\x4e\xee" + push(bytes(32)) + b"\x91"))
        # OUTPUTSTATEROOT likewise.
        self.assertTrue(ok(b"\x00\xef" + push(bytes(32)) + b"\x91"))
        self.assertTrue(ok(b"\x4e\xef" + push(other) + b"\x91"))
        with self.assertRaisesRegex(VMError, "output index"):
            ok(b"\x4f\xef")
        # STATEVERIFY consumes the root and checks the active coin.
        self.assertTrue(ok(push(state) + b"\xed\x4e"))
        for root, message in ((other, "mismatch"), (state[:31], "32 bytes")):
            with self.subTest(message=message), self.assertRaisesRegex(VMError, message):
                ok(push(root) + b"\xed\x4e")
        stateless = spend_context()
        with self.assertRaisesRegex(VMError, "lacks HAS_STATE"):
            evaluate(push(state) + b"\xed\x4e", (), PROFILE, invocation=stateless)
        with self.assertRaisesRegex(VMError, "requires a spend"):
            evaluate(b"\x79" + push(state) + b"\xed\x4e", (), PROFILE, invocation=mint_context())


    def test_statehash_and_enforceoutput_fail_closed(self):
        # Assigned, so neither is a success byte; executing either is unsupported.
        for op in (0xc3, 0xeb):
            with self.subTest(op=hex(op)), self.assertRaises(UnsupportedFeature):
                evaluate(bytes((0x00, op)), (), PROFILE, invocation=spend_context())


if __name__ == "__main__":
    unittest.main()
