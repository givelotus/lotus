"""P05 size-bound charge vectors independent of VM execution."""

import unittest

from lotus_v2_reference.vm import ASSIGNED, VMError, VMProfile, U128_MAX, decode, evaluate, static_cost
from lotus_v2_reference.vm_cost import UNKNOWN, static_size_cost


def price(operands, results):
    return 1 + sum(operands) + sum(results)


def profile(costs=None):
    return VMProfile(512, 8, 128, 16, 8, 256, 8, 10_000_000, 1,
                     costs if costs is not None else {op: price for op in ASSIGNED})


def sized(script, *, initial=(), inputs=0, outputs=0, fields=None, selected=None):
    vm_profile = selected or profile()
    return static_size_cost(decode(bytes.fromhex(script), vm_profile), vm_profile,
                            initial_sizes=initial, script_length=len(bytes.fromhex(script)),
                            input_count=inputs, output_count=outputs, field_sizes=fields)


class SizeCostTests(unittest.TestCase):
    def test_profile_copies_and_freezes_charge_schedule(self):
        mutable = {op: 1 for op in ASSIGNED}
        vm_profile = profile(mutable)
        mutable[0x4e] = 900
        self.assertEqual(vm_profile.opcode_costs[0x4e], 1)
        with self.assertRaises(TypeError):
            vm_profile.opcode_costs[0x4e] = 900

    def test_exact_push_hash_and_underflow_fallback(self):
        # PUSH_3 costs 1+3; SHA256 costs 1+3+32.
        self.assertEqual(sized("03616263b8").cost, 40)
        underflow = sized("b8")
        self.assertEqual(underflow.state, UNKNOWN)
        self.assertEqual(underflow.cost, 1 + 6*128 + 4*128)

    def test_condition_merge_uses_larger_arm_and_skipped_underflow(self):
        # ZERO IF PUSH_1 ELSE PUSH_8 ENDIF SHA256
        script = "006101616308" + "62"*8 + "64b8"
        self.assertEqual(sized(script).cost, 86)
        self.assertEqual(sized("006179634e64").state, UNKNOWN)
        # Underflow in the skipped arm charges at the maximum, without rejecting.
        self.assertGreater(sized("0061b8634e64").cost, 128)

    def test_pick_and_field_specific_bounds(self):
        direct = sized("007d", initial=(3, 100))
        self.assertEqual(direct.state.main, (3, 100, 100))
        variable = sized("7d", initial=(3, 100, 16))
        self.assertEqual(variable.state.main, (3, 100, 100))
        wide_profile = VMProfile(512, 8, 1024, 16, 8, 2048, 8, 10_000_000, 1,
                                 {op: price for op in ASSIGNED})
        self.assertEqual(sized("00e7", fields={0xe7: (45, 812)}, selected=wide_profile).cost,
                         17 + (1 + 16 + 45))
        self.assertEqual(sized("e7", initial=(16,), fields={0xe7: (45, 812)},
                               selected=wide_profile).cost, 1 + 16 + 812)
        self.assertEqual(sized("f0").state.main, (1,))

    def test_enumerate_charges_the_numeric_width_of_its_count(self):
        vm = VMProfile(512, 8, 8192, 16, 8, 65536, 8, 10_000_000, 1,
                       {op: price for op in ASSIGNED})
        for initial, width in (((0,), 16), ((15,), 16), ((32,), 32), ((1024,), 1024), ((8192,), 1024)):
            with self.subTest(initial=initial):
                cost = sized("69796a4e", initial=initial, selected=vm).cost
                self.assertEqual(cost, 1 + width + 256 * (1 + 17) + 17)
        # An empty stack or unknown state still reserves a full numeric operand.
        for prefix in ("", "79"):
            self.assertEqual(sized(prefix + "696a", selected=vm).cost
                             - sized(prefix, selected=vm).cost, 1 + 1024 + 256)

    def test_transaction_count_loops_stop_at_256(self):
        for script in ("c969796a4e", "ca69796a4e"):
            with self.subTest(script=script):
                self.assertEqual(sized(script, inputs=300, outputs=300).cost,
                                 sized(script, inputs=256, outputs=256).cost)

    def test_loop_bounds_and_break_height(self):
        # N(1) ENUMERATE DROP ENDENUMERATE N(1): the literal bound is 1.
        no_growth = sized("4e69796a4e")
        self.assertEqual(no_growth.cost, 17 + 17 + 1*(1+17) + 17)
        # DUP ENUMERATE DROP ENDENUMERATE: a computed bound is charged at 256.
        generic = sized("7a69796a", initial=(16,))
        self.assertEqual(generic.cost, (1+16+16) + 17 + 256*(1+17))
        # TXINPUTCOUNT/TXOUTPUTCOUNT ENUMERATE is charged at that count.
        counted = sized("c969796aca69796a", inputs=3, outputs=5)
        self.assertEqual(counted.cost, 17 + 17 + 3*(1+17) + 17 + 17 + 5*(1+17))
        growing = sized("4e697a6a")
        self.assertEqual(growing.state, UNKNOWN)
        self.assertGreater(growing.cost, no_growth.cost)
        equal_break = sized("c969794e6b6a", inputs=1)
        self.assertEqual(equal_break.state.main, ())
        unequal_break = sized("c9694e6b6a", inputs=1)
        self.assertEqual(unequal_break.state, UNKNOWN)
        # Even with one runtime input, I×O nested loops charge full I×O.
        flat_profile = profile({op: 1 for op in ASSIGNED})
        # TXINPUTCOUNT ENUMERATE (TXOUTPUTCOUNT ENUMERATE DROP END) DROP END:
        # 1 + 1 + 3*(1 + (1 + 1 + 4*(1 + 1)) + 1)
        nested = sized("c969ca69796a796a", inputs=3, outputs=4, selected=flat_profile)
        self.assertEqual(nested.cost, 38)

    def test_cond_break_pops_two_and_falls_through(self):
        # N(1) ENUMERATE [DROP ZERO ONE COND_BREAK] ENDENUMERATE: the exit and the
        # fall-through both leave the loop's entry height, so the state stays known.
        level = sized("4e6979004e6d6a")
        self.assertEqual(level.state.main, ())
        # N(1) + ENUMERATE + 1*(ENDENUMERATE + DROP + ZERO + ONE + COND_BREAK(16, 16))
        self.assertEqual(level.cost, 17 + 17 + 1*(1 + 17 + 17 + 17 + (1+16+16)))
        # Leaving the index on the stack makes both heights differ from entry.
        self.assertEqual(sized("4e694e4e6d6a").state, UNKNOWN)
        # Outside a loop it has no exit target and the sequence continues.
        self.assertEqual(sized("004e6d").state.main, ())

    def test_break_depth_is_charged_at_its_slot_bound(self):
        # The same loop with a 32-byte depth: COND_BREAK(32, 16), and the push is
        # one byte of framing and 32 of data.
        wide = "20" + "01" + "00" * 31
        level = sized("4e697900" + wide + "6d6a")
        self.assertEqual(level.cost, 17 + 17 + 1*(1 + 17 + 17 + 33 + (1+32+16)))

    def test_a_product_is_bounded_by_the_sum_of_its_operands(self):
        # Two 16-byte numbers multiply to a 32-byte bound, and squaring that
        # gives 64: each later instruction is charged by the wider bound.
        n16 = "10" + "02" + "00" * 15
        self.assertEqual(sized(n16 + n16 + "a0").state.main, (32,))
        self.assertEqual(sized(n16 + n16 + "a0" + "7aa0").state.main, (64,))
        # The bound stops at the element limit, 128 bytes in this test profile.
        self.assertEqual(sized(n16 + "7aa0" * 3).state.main, (128,))
        self.assertEqual(sized(n16 + "7aa0" * 7).state.main, (128,))
        wide = VMProfile(512, 8, 8192, 16, 8, 65536, 8, 10_000_000, 1,
                         {op: price for op in ASSIGNED})
        self.assertEqual(sized(n16 + "7aa0" * 7, selected=wide).state.main, (2048,))

    def test_statehash_charges_items_count_and_framing(self):
        # PUSH aa (2) + PUSH empty (1) + N(2) (17), then STATEHASH pops the count
        # (16) and items of sizes 0 and 1, adds framing CS(2)+CS(0)+CS(1) = 3,
        # and pushes 32: 1 + (16+0+1+3) + 32 = 53.
        literal = sized("01aa4c004fc3")
        self.assertEqual(literal.state.main, (32,))
        self.assertEqual(literal.cost, 2 + 1 + 17 + 53)
        # Without a literal count: 65 operands at the 128-byte element limit,
        # framing CS(64) + 64*CS(128) = 65, four results at the limit.
        worst = sized("c3")
        self.assertEqual(worst.state, UNKNOWN)
        self.assertEqual(worst.cost, 1 + 65*128 + 65 + 4*128)

    def test_enforceoutput_exact_shape_and_per_output_charge(self):
        scanned = VMProfile(512, 8, 128, 16, 8, 256, 8, 10_000_000, 1,
                            {op: price for op in ASSIGNED}, per_tx_output_cost=5)
        empty = "08" + "00" * 8  # the 8-byte template with every mode off
        # PUSH_8 (1+8) + ZERO (1+16) + eb: claim 16 and template 8 popped,
        # nothing pushed (1+24), plus 5 per output for 3 outputs.
        exact = sized(empty + "00eb", outputs=3, selected=scanned)
        self.assertEqual(exact.state.main, ())
        self.assertEqual(exact.cost, 9 + 17 + 25 + 15)
        # FROM_STACK value and one stack root: PUSH_32 root (1+32), N(5) (1+16),
        # template, ZERO, then eb pops 16+8+16+32 (1+72) plus 5 x 2 outputs.
        tpl = "08" + "03" + "00" + "0000" + "0100" + "00" + "00"
        root = "20" + "11" * 32
        shaped = sized(root + "52" + tpl + "00eb", outputs=2, selected=scanned)
        self.assertEqual(shaped.state.main, ())
        self.assertEqual(shaped.cost, 33 + 17 + 9 + 17 + 73 + 10)
        # Unknown template: 21 operands and 4 results at the 128-byte limit.
        worst = 1 + 21*128 + 4*128 + 10
        self.assertEqual(sized("eb", outputs=2, selected=scanned).cost, worst)
        self.assertEqual(sized("eb", outputs=2, selected=scanned).state, UNKNOWN)
        # A claim that is not a push (DUP) also falls back to the worst case.
        dup = sized(empty + "007aeb", outputs=2, selected=scanned)
        self.assertEqual(dup.state, UNKNOWN)
        self.assertEqual(dup.cost, 9 + 17 + 33 + worst)

    def test_static_cost_matches_size_pass(self):
        vm_profile = profile()
        ast = decode(bytes.fromhex("03616263b8"), vm_profile)
        self.assertEqual(static_cost(ast, vm_profile, input_count=0, output_count=0,
                                     script_length=5), 40)

    def test_lock_checks_pop_kind_and_bound(self):
        # P03: CHECKLOCKTIMEVERIFY (f3) and CHECKSEQUENCEVERIFY (f4) take
        # N(kind) N(bound) and push nothing. ONE (1+16), PUSH_16 (1+16), then
        # the check on two 16-byte operands (1+32); the state stays Known.
        bound = "10" + "e8030000000000000000000000000000"
        for op in ("f3", "f4"):
            charge = sized("4e" + bound + op)
            self.assertEqual(charge.state.main, ())
            self.assertEqual(charge.cost, 17 + 17 + 33)
        # The script after a lock check keeps exact bounds: the HTLC refund
        # shape, ONE PUSH_16 CLTV DUP PUSH_32 CHECKSIGVERIFY DROP ONE.
        refund = sized("4e" + bound + "f37a20" + "11" * 32 + "bc794e", initial=(64,))
        self.assertEqual(refund.state.main, (16,))
        self.assertEqual(refund.cost, 67 + (1 + 64 + 64) + 33 + (1 + 32 + 64) + 65 + 17)

    def test_zero_bound_body_above_cap_and_positive_bound(self):
        # TXINPUTCOUNT ENUMERATE DROP N(1) DROP ENDENUMERATE N(1). Zero inputs:
        # 7 script bytes + TXINPUTCOUNT 17 + ENUMERATE 17 + N(1) 17 = 58.
        # Each input adds ENDENUMERATE 1 + DROP 17 + N(1) 17 + DROP 17 = 52.
        script = bytes.fromhex("c969794e796a4e")
        limited = VMProfile(512, 8, 128, 16, 8, 256, 8, 58, 1,
                            {op: price for op in ASSIGNED})
        result = evaluate(script, (), limited, input_count=0)
        self.assertTrue(result.success)
        self.assertEqual(result.charged_cost, 58)
        with self.assertRaises(VMError):
            evaluate(script, (), limited, input_count=1)
        enough = VMProfile(512, 8, 128, 16, 8, 256, 8, 110, 1,
                           {op: price for op in ASSIGNED})
        self.assertEqual(evaluate(script, (), enough, input_count=1).charged_cost, 110)

    def test_zero_bound_does_not_hide_u128_overflow(self):
        overflow_control = VMProfile(512, 8, 128, 16, 8, 256, 8,
                                     U128_MAX, 1,
                                     {op: U128_MAX if op == 0x6a else 1
                                      for op in ASSIGNED})
        with self.assertRaisesRegex(VMError, "static cost exceeds bound"):
            evaluate(bytes.fromhex("c969796a4e"), (), overflow_control, input_count=0)
        worst_overflow = VMProfile(512, 8, 128, 16, 8, 256, 8,
                                   U128_MAX, 1,
                                   {op: (lambda a, b: U128_MAX + 1 if 128 in (*a, *b) else 1)
                                    if op == 0xb8 else 1 for op in ASSIGNED})
        with self.assertRaisesRegex(VMError, "static cost exceeds bound"):
            evaluate(bytes.fromhex("c9697ab86a4e"), (), worst_overflow, input_count=0)
        huge = VMProfile(512, 8, (1 << 64) - 1, 16, 8, 256, 8,
                         U128_MAX, 1,
                         {op: (lambda a, b: 1 + sum(a) * ((1 << 64) - 1)
                               + sum(b)) if op == 0xb8 else 1
                          for op in ASSIGNED})
        with self.assertRaisesRegex(VMError, "static cost exceeds bound"):
            evaluate(bytes.fromhex("c96979b86a4e"), (), huge, input_count=0)

    def test_break_in_skipped_code_is_runtime_only(self):
        selected = profile()
        self.assertTrue(evaluate(bytes.fromhex("00614e6b634e64"), (), selected).success)
        self.assertTrue(evaluate(bytes.fromhex("00696b6a4e"), (), selected).success)
        with self.assertRaisesRegex(VMError, "BREAK depth outside"):
            evaluate(bytes.fromhex("4e614e6b634e64"), (), selected)
        for malformed in ("00616b", "006b6a"):
            with self.assertRaises(VMError):
                evaluate(bytes.fromhex(malformed), (), selected)

    def test_constant_path_index_uses_that_slot(self):
        # 00 is the path slot. The input index is already on the stack.
        slot0 = sized("00db", initial=(16,), fields={0xdb: (4, 50)})
        slot1 = sized("4edb", initial=(16,), fields={0xdb: (4, 50)})
        any_slot = sized("db", initial=(16, 16), fields={0xdb: (4, 50)})
        out0 = sized("00e6", initial=(16,), fields={0xe6: (4, 50)})
        self.assertEqual(slot0.state.main, (4,))
        self.assertEqual(slot1.state.main, (50,))
        self.assertEqual(any_slot.state.main, (50,))
        self.assertEqual(out0.state.main, (4,))
        self.assertEqual(slot0.cost, 17 + (1 + 16 + 16 + 4))
        self.assertEqual(slot1.cost, 17 + (1 + 16 + 16 + 50))
        self.assertEqual(any_slot.cost, 1 + 16 + 16 + 50)
        self.assertEqual(out0.cost, slot0.cost)
        self.assertLess(slot0.cost, any_slot.cost)
        # A constant past the hint vector still pays the widest slot.
        self.assertEqual(sized("52db", initial=(16,), fields={0xdb: (4, 50)}).state.main,
                         (50,))

    def test_merkle_step_charges_four_algorithms(self):
        def step(script, tail, selected=None):
            zero = sized(script, initial=(32, 0) + tail, selected=selected)
            wide = sized(script, initial=(32, 64) + tail, selected=selected)
            # Two proof steps, plus the 64-byte operand bound itself.
            return (wide.cost - zero.cost - 64) // 2

        blake_tagged = 1 + 96 + 32
        pair = 1 + 64 + 32
        self.assertEqual(step("00c0", ()), blake_tagged)
        self.assertNotEqual(step("00c0", ()), pair)
        self.assertEqual(step("4ec0", ()), pair)
        self.assertEqual(step("4fc0", ()), pair)
        self.assertEqual(step("50c0", ()), pair)
        nonconstant = step("c0", (16,))
        for selector in ("00c0", "4ec0", "4fc0", "50c0"):
            self.assertGreaterEqual(nonconstant, step(selector, ()))
        self.assertEqual(nonconstant, blake_tagged)
        # Unknown proofs pay the full step cap, and algorithm 0 dominates.
        base = 1 + 6 * 128 + 4 * 128
        self.assertEqual(sized("c0").cost, base + 64 * blake_tagged)
        self.assertEqual(sized("c1").cost, base + 4 * blake_tagged)
        iteration = 1 + base + 64 * blake_tagged
        # TXINPUTCOUNT (1+16) and ENUMERATE with its 16-byte bound (1+16).
        header = 17 + 17
        self.assertEqual(sized("c969c06a", inputs=0).cost, header)
        self.assertEqual(sized("c969c06a", inputs=1).cost, header + iteration)
        self.assertEqual(sized("c969c06a", inputs=2).cost, header + 2 * iteration)

        def sha_heavy(op):
            per = 100 if op == 0xb8 else 1
            return lambda operands, results, per=per: 1 + per * sum(operands) + sum(results)

        heavy = profile({op: sha_heavy(op) for op in ASSIGNED})
        sha_step = 1 + 100 * 64 + 32
        self.assertEqual(step("4fc0", (), heavy), sha_step)
        self.assertGreater(sha_step, step("00c0", (), heavy))
        self.assertGreater(sha_step, step("50c0", (), heavy))
        self.assertEqual(step("c0", (16,), heavy), sha_step)

    def test_bigint_quadratic_limb_cost_scaling(self):
        wide_profile = VMProfile(512, 8, 2048, 16, 8, 4096, 8, 10_000_000, 1,
                                 {op: price for op in ASSIGNED})
        c16 = sized("a0", initial=(16, 16), selected=wide_profile)
        c32 = sized("a0", initial=(32, 32), selected=wide_profile)
        c64 = sized("a0", initial=(64, 64), selected=wide_profile)
        self.assertEqual(c16.state.main, (32,))
        self.assertEqual(c32.state.main, (64,))
        self.assertEqual(c64.state.main, (128,))
        self.assertLess(c16.cost, c32.cost)
        self.assertLess(c32.cost, c64.cost)
        # Unknown state must charge at least as much as Known state on 1024B operands.
        for op_hex, arity in (("a0", 2), ("a1", 2), ("a2", 2), ("b2", 2), ("b3", 1), ("b4", 1)):
            known_1024 = sized(op_hex, initial=(1024,) * arity, selected=wide_profile).cost
            unknown = sized(op_hex, initial=(), selected=wide_profile).cost
            self.assertGreaterEqual(unknown, known_1024)
        # 32-byte push before NUM2BIN or PICK is not treated as a 16-byte constant literal.
        num2bin_32 = sized("20" + "10" + "00" * 31 + "8a", initial=(16,), selected=wide_profile)
        self.assertEqual(num2bin_32.state.main, (2048,))
        pick_32 = sized("20" + "00" * 32 + "7d", initial=(16, 64), selected=wide_profile)
        self.assertEqual(pick_32.state.main, (16, 64, 64))

    def test_roll_depth_surcharge_under_approved_pricing(self):
        from lotus_v2_reference.approved_cost import approved_vm_profile

        approved = approved_vm_profile()
        push16 = lambda n: "10" + n.to_bytes(16, "little", signed=True).hex()
        # Literal depth d pays floor(d / 32) on ROLL (7e) and 0 on PICK (7d).
        for depth in (0, 31, 32, 63, 64, 96):
            roll = sized("4e" * 40 + push16(depth) + "7e", initial=(32,) * 60, selected=approved).cost
            pick = sized("4e" * 40 + push16(depth) + "7d", initial=(32,) * 60, selected=approved).cost
            self.assertEqual(roll - pick, depth // 32, depth)
        # Dynamic index in known state pays floor((remaining - 1) / 32).
        for n in (1, 32, 33, 34, 64):
            roll = sized("7e", initial=(32,) * n, selected=approved).cost
            # POP index leaves n - 1 items; base 1 + ceil((32 + 32) / 1024) = 2 for n >= 2,
            # or ceil((32 + 8192) / 1024) = 9 for n == 1 (empty after pop), plus depth surcharge.
            expected_base = 10 if n == 1 else 2
            expected_depth = (n - 2) // 32 if n >= 2 else 0
            self.assertEqual(roll, expected_base + expected_depth, n)
        # Underflow / unknown state pays floor(max_stack_items / 32) = 31 extra.
        roll_empty = sized("7e", initial=(), selected=approved).cost
        pick_empty = sized("7d", initial=(), selected=approved).cost
        self.assertEqual(roll_empty - pick_empty, approved.max_stack_items // 32)


if __name__ == "__main__":
    unittest.main()
