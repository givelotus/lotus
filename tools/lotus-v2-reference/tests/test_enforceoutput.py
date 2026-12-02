"""ENFORCEOUTPUT (0xeb): template parsing, operand order, matching and records."""

import unittest

from lotus_v2_reference.deferred import OutputClaim, StateAuthorization
from lotus_v2_reference.encoding import Output, Profile as OutputProfile
from lotus_v2_reference.vm import ASSIGNED, VMError, VMProfile, evaluate, number
from lotus_v2_reference.vm_context import InputView, InvocationContext

A, B, C, D = (bytes([n]) * 32 for n in (0xa1, 0xb2, 0xc3, 0xd4))
S = bytes([0x5e]) * 32
TOKEN = bytes([0x44]) * 32
PROFILE = VMProfile(512, 8, 128, 32, 8, 2048, 8, 100_000, 1, {op: 1 for op in ASSIGNED})
OUTPUTS = OutputProfile(16, 16, 844, 8192)

# The spent coin: branches A B C, paths (0) and (1, 2); the active branch is C.
COIN = Output(0, 500, None, (A, B, C), ((0,), (1, 2)))
O_NATIVE = Output(0, 100, None, (A,), ((0,),))                  # 0
O_TOKEN = Output(1, 50, TOKEN, (B,), ((0,),))                   # 1
O_LIKE_COIN = Output(0, 30, None, (A, B, C), ((0,), (1, 2)))    # 2
O_BURN = Output(2, 5, None, (A,), ())                           # 3
O_STATE = Output(4, 20, None, (C,), ((0,),), S)                 # 4
O_SWAPPED = Output(0, 30, None, (A, B, D), ((0,), (1, 2)))      # 5
ALL = (O_NATIVE, O_TOKEN, O_LIKE_COIN, O_BURN, O_STATE, O_SWAPPED)


def spend(outputs=ALL):
    return InvocationContext((InputView(1, COIN),), tuple(outputs), "spend", 0, C,
                             OUTPUTS, 1, 2)


def mint(outputs):
    return InvocationContext((InputView(1, COIN), InputView(3, None, TOKEN)), tuple(outputs),
                             "mint", 1, TOKEN, OUTPUTS, None, None, 9)


def template(flags=0, *, value=None, token=None, count=0, mask=0, smask=0, state=0,
             out=0, state_root=None, index=None, roots=(), paths=None, extra=b""):
    data = bytes([flags])
    if value is not None:
        data += value.to_bytes(8, "little")
    if token is not None:
        data += token
    data += bytes([count]) + mask.to_bytes(2, "little") + smask.to_bytes(2, "little")
    data += bytes([state, out])
    if state_root is not None:
        data += state_root
    if index is not None:
        data += index.to_bytes(2, "little")
    data += b"".join(roots)
    if paths is not None:
        data += bytes([len(paths)]) + b"".join(bytes([len(p), *p]) for p in paths)
    return data + extra


def push(data: bytes) -> bytes:
    return bytes([len(data)]) + data


def enforce(tpl: bytes, ctx, *, claim=0, before=b""):
    """<before> <template> N(claim) ENFORCEOUTPUT ONE."""
    script = before + push(tpl) + push(number(claim)) + b"\xeb\x4e"
    if ctx.invocation_kind == "mint":
        script = b"\x79" + script  # drop the minted delta first
    result = evaluate(script, (), PROFILE, invocation=ctx)
    assert not result.automatic
    return result


def matched(tpl: bytes, ctx=None, **kw) -> tuple[int, ...]:
    records = enforce(tpl, ctx or spend(), **kw).records
    claims = [r for r in records if isinstance(r, OutputClaim)]
    assert len(claims) == 1
    return claims[0].matches


class EnforceOutputTests(unittest.TestCase):
    def test_empty_template_matches_spendable_stateless_outputs(self):
        # Not burn (bit 6 clear) and no state (state_mode 0): 0, 1, 2 and 5.
        result = enforce(template(), spend(), claim=7)
        self.assertEqual(result.stack, (number(1),))
        self.assertEqual(result.records, (OutputClaim(7, (0, 1, 2, 5)),))

    def test_value_modes(self):
        self.assertEqual(matched(template(0x01, value=50)), (1,))         # EXACT
        self.assertEqual(matched(template(0x02, value=31)), (0, 1))       # MIN
        # FROM_STACK: the value is pushed below the template.
        self.assertEqual(matched(template(0x03), before=push(number(30))), (2, 5))
        with self.assertRaisesRegex(VMError, "value range"):
            matched(template(0x03), before=b"\x4d")  # N(-1)

    def test_token_modes(self):
        self.assertEqual(matched(template(0x04)), (0, 2, 5))              # native only
        self.assertEqual(matched(template(0x08, token=TOKEN)), (1,))      # exact token
        self.assertEqual(matched(template(0x08, token=bytes(32))), (0, 2, 5))  # zero = native
        # SELF in a spend is the active branch root C: no output carries token C.
        with self.assertRaisesRegex(VMError, "no matching output"):
            matched(template(0x0c))
        # SELF in a mint is the minted token.
        self.assertEqual(matched(template(0x0c), mint((O_NATIVE, O_TOKEN))), (1,))

    def test_burn_bit_selects_burn_outputs(self):
        self.assertEqual(matched(template(0x40)), (3,))

    def test_branch_count_and_omit_path_pins(self):
        self.assertEqual(matched(template(count=3)), (2, 5))
        self.assertEqual(matched(template(count=1)), (0, 1))
        # Slot 0 pinned to A under OMIT also requires A on every path: output 2
        # has A at slot 0 but path (1, 2) lacks it.
        self.assertEqual(matched(template(mask=1, roots=(A,))), (0,))
        # A burn compares pins by slot only.
        self.assertEqual(matched(template(0x40, mask=1, roots=(A,))), (3,))

    def test_explicit_and_inherited_paths(self):
        self.assertEqual(matched(template(0x10, paths=((0,), (1, 2)))), (2, 5))
        # INHERIT: coin's paths and branch count, unpinned slots equal the coin's.
        self.assertEqual(matched(template(0x20)), (2,))
        # Pinning slot 2 to D from the stack admits only the swapped output.
        self.assertEqual(matched(template(0x20, smask=4), before=push(D)), (5,))
        # Wildcard: unpinned slots may hold anything.
        self.assertEqual(matched(template(0xa0)), (2, 5))
        with self.assertRaisesRegex(VMError, "inherit in mint"):
            matched(template(0x20), mint((O_NATIVE,)))

    def test_state_modes_authorize_matches(self):
        result = enforce(template(state=1, state_root=S), spend(), claim=3)
        self.assertEqual(result.records, (StateAuthorization((4,)), OutputClaim(3, (4,))))
        result = enforce(template(state=2), spend(), before=push(S))
        self.assertEqual(result.records, (StateAuthorization((4,)), OutputClaim(0, (4,))))
        with self.assertRaisesRegex(VMError, "template zero state root"):
            matched(template(state=1, state_root=bytes(32)))
        with self.assertRaisesRegex(VMError, "zero state"):
            matched(template(state=2), before=push(bytes(32)))

    def test_output_selector(self):
        self.assertEqual(matched(template(out=1, index=1)), (1,))
        self.assertEqual(matched(template(out=2), before=push(number(5))), (5,))
        with self.assertRaisesRegex(VMError, "no matching output"):
            matched(template(0x01, value=100, out=1, index=1))
        with self.assertRaisesRegex(VMError, "index out of range"):
            matched(template(out=1, index=6))

    def test_stack_operands_pop_in_order(self):
        # Bottom to top: index, state, roots in ascending slot order, value.
        target = Output(4, 30, None, (A, B, C), ((0,), (1, 2)), S)
        before = push(number(1)) + push(S) + push(A) + push(C) + push(number(30))
        tpl = template(0x23, smask=0b101, state=2, out=2)
        result = enforce(tpl, spend((O_NATIVE, target)), claim=30, before=before)
        self.assertEqual(result.records, (StateAuthorization((1,)), OutputClaim(30, (1,))))
        # Roots pushed in the wrong order pin slot 0 to C: no match.
        swapped = push(number(1)) + push(S) + push(C) + push(A) + push(number(30))
        with self.assertRaisesRegex(VMError, "no matching output"):
            enforce(tpl, spend((O_NATIVE, target)), claim=30, before=swapped)

    def test_malformed_templates_and_claims(self):
        cases = {
            "template paths mode": template(0x30),
            "trailing bytes": template(extra=b"\x00"),
            "mask overlap": template(mask=1, smask=1, roots=(A,)),
            "beyond branch count": template(count=1, mask=2, roots=(A,)),
            "branch count": template(count=17),
            "state mode": template(state=3),
            "output mode": template(out=3),
            "burn inherits paths": template(0x60),
            "burn with paths": template(0x50, paths=((0,),)),
            "truncated": template()[:-1],
        }
        for message, tpl in cases.items():
            with self.subTest(message), self.assertRaisesRegex(VMError, message):
                matched(tpl)
        with self.assertRaisesRegex(VMError, "claim range"):
            matched(template(), claim=-1)
        with self.assertRaisesRegex(VMError, "claim range"):
            matched(template(), claim=1 << 64)
        with self.assertRaisesRegex(VMError, "no matching output"):
            matched(template(0x01, value=12345))


if __name__ == "__main__":
    unittest.main()
