"""Checks for the D08 resource calibration (lotus_v2_reference.resources).

Standard library only:

    PYTHONPATH=tools/lotus-v2-reference python3 -m unittest tools/lotus-v2-reference/tests/test_resources.py
"""

import unittest
from dataclasses import replace

from lotus_v2_reference import resources as r
from lotus_v2_reference.monetary import (
    MAX_MONEY, U64, U128, FeeIndex, Profile, required_block_burn, transaction_cost,
)


class ShapeArithmetic(unittest.TestCase):
    def test_development_profile_numbers_are_reproduced(self):
        # development-profile.md section 2: the 103-byte coinbase has L = 5,454
        # (its output's Coin includes the 17-byte lifespan suffix), envelope 993
        # and, at knee 18, C_block = 6,560 under conservative-block-cost-1.
        cb = r.coinbase(1)
        self.assertEqual(cb.wire, 103)
        self.assertEqual(r.dev_linear_cost(cb), 5_454)
        self.assertEqual(r.dev_envelope_cost(1, r.cs(cb.wire)), 993)
        self.assertEqual(r.DEV.knee, 18)
        self.assertEqual(r.DEV.tx_cost(5_454) + 993, 6_560)
        self.assertEqual(r.DEV.required(6_560, 65_536), 0)
        self.assertEqual(r.DEV.required(6_560, U64), 6_559)

    def test_wire_sizes_match_the_grammar(self):
        self.assertEqual(r.NATIVE.length, 45)
        self.assertEqual(r.TOKEN.length, 77)
        # P02: every Coin carries the 17-byte version and lifespan suffix.
        self.assertEqual(r.NATIVE.coin_length, 116)
        spend = r.bare_key_spend()
        self.assertEqual((spend.core, spend.full), (79, 145))
        self.assertEqual(r.payment().wire, 251)
        big = r.max_transaction(1)
        self.assertEqual(big.outputs[0].length, 844)  # MAX_OUTPUT_BYTES with state
        self.assertEqual(big.outputs[0].coin_length, 917)  # MAX_COIN_BYTES with state

    def test_burn_formulas_agree_with_monetary_module(self):
        profile = Profile(20, 18, 10, 1 << 34, 32, 32, 546, 1000, 1, 1)
        for lin in (0, 1, 1_183, 74_827, 1 << 40):
            self.assertEqual(r.REC_100K.tx_cost(lin), transaction_cost(lin, profile))
        # The calibration model is the approved fixed rule: the P05 rule at the
        # calibration point (S = T_g, W = W_g) for blocks up to E_min, where the
        # subsidy branch of Q is zero.
        calibration = FeeIndex(subsidy=1, work=1)
        for c, e in ((1_060, 0), (14_290_000_000, 1 << 34), (1 << 34, U64)):
            self.assertEqual(r.REC_100K.required(c, e),
                             required_block_burn(0, c, e, calibration, profile))
            self.assertEqual(r.REC_100K.required(c, e),
                             required_block_burn(c, c, e, FeeIndex(U64, 1), profile))


class Schedule(unittest.TestCase):
    def test_every_measured_case_is_covered_with_margin(self):
        for name, need, scheduled, ok in r.fit_opcodes():
            with self.subTest(name):
                self.assertTrue(ok, f"{name}: needs {need}, scheduled {scheduled}")

    def test_charges_are_nondecreasing_in_operand_bounds(self):
        for op, charge in r.recommended_opcodes().items():
            last = -1
            for n in (0, 1, 16, 17, 1023, 1024, 1025, 8192):
                value = charge.charge((n,), (n,))
                self.assertGreaterEqual(value, last, hex(op))
                last = value

    def test_outer_weights_cover_measurements(self):
        env, s, m = r.ENVELOPE, r.RECOMMENDED, r.MEASURED_NS
        self.assertGreaterEqual(s.h(67), env.weight(m["tagged_blake3_67"]))
        self.assertGreaterEqual(s.h(0), env.weight(m["tagged_blake3_0"]))
        # The 4M-key update, extended by its measured growth per doubling to 2^27 keys.
        per_doubling = (m["state_update_4m"] - m["state_update_1m"]) / 2
        at_1e8 = m["state_update_4m"] + 5 * per_doubling
        cpu = s.state_key(99) - s.key_read
        self.assertGreaterEqual(cpu, env.weight(at_1e8))
        self.assertGreaterEqual(s.coin_read, env.weight(m["mdbx_get_warm_10m"]))
        self.assertEqual(s.key_read, env.cu_per_read)
        self.assertGreaterEqual(r.INVOCATION_BASE, env.weight(m["vm_baseline"]))

    def test_checkdatasig_selector(self):
        self.assertEqual(r.checkdatasig_charge(0), r.SIG_BIP340)
        self.assertEqual(r.checkdatasig_charge(1), r.SIG_P256)
        self.assertEqual(r.checkdatasig_charge(None), r.SIG_ED25519_TARGET)
        self.assertEqual(r.checkdatasig_charge(None, r.SIG_ED25519_AS_BUILT), r.SIG_ED25519_AS_BUILT)


class Recommendation(unittest.TestCase):
    def test_payments_sit_in_the_flat_region(self):
        burn = r.REC_100K
        for tx, limit in ((r.payment(), 0.01), (r.payment(10, 1), 0.05), (r.payment(100, 1), 0.30)):
            lin = r.linear_cost(tx)
            self.assertLess((burn.tx_cost(lin) - lin) / lin, limit, tx.name)

    def test_ordinary_use_pays_only_the_byte_floor_up_to_the_design_load(self):
        for tps in (1, 1_000, 10_000, 100_000):
            o = r.block_outcome(tps, r.REC_100K, 100_000, r.SET_A.tail)
            self.assertLessEqual(o.required, o.burned_min, tps)
            self.assertEqual(o.fee_needed, o.min_fee)

    def test_a_spike_from_a_quiet_chain_against_the_launch_block(self):
        # The fixed quadratic term is set in atoms and does not follow the
        # subsidy. It was sized when a launch block paid 150,378 XPI, and a
        # double-size block then burned more than two launch subsidies. At the
        # 2026-12-05 constants (1,000,700 XPI) the same burn is under a third
        # of one. OPEN (P05 G2): re-size S_quad or rely on the subsidy branch.
        o = r.block_outcome(2 * r.DESIGN_TPS, r.REC_100K, 100_000, r.SET_A.launch, ema=0)
        self.assertGreater(o.required, 2 * 150_378 * r.ATOMS_PER_XPI)
        self.assertLess(3 * o.required, r.SET_A.launch)

    def test_honest_payout_is_positive(self):
        for burn, fee in ((r.REC_100K, 100_000), (r.REC_1K, 1_000)):
            for tps in (0, 1, 1_000, 100_000, 200_000):
                for subsidy in (r.SET_A.launch, r.SET_A.tail, r.SET_A.tail // 4):
                    o = r.block_outcome(tps, burn, fee, subsidy)
                    self.assertGreater(o.payout_users_pay, 0)
                    if fee == 100_000:
                        # At the recommended fee floor even minimum-fee
                        # payments fund the floor up to twice the design load.
                        self.assertGreater(o.payout_min_fees, 0)

    def test_coinbase_block_affordable_below_the_g3_threshold(self):
        # P05 liveness (G3), relative to the tail: affordable whenever the
        # decayed burn is below D*(T). Checked at the smallest tail there is.
        for burn in (r.REC_100K, r.REC_1K, *r.ALTERNATIVES):
            with self.subTest(burn.name):
                live = r.liveness(burn)
                self.assertTrue(live["ok"])
                self.assertGreater(live["threshold"], 0)
                # Just below D* the tail still covers max(K, R): U_required fits.
                below = r.liveness(burn, decayed_burn=live["threshold"] * 99 // 100)
                self.assertGreaterEqual(below["payout"], 0)

    def test_development_shifts_would_fail_the_spike_guard_only_by_design(self):
        # S_linear 64 turns the EMA term off; the development profile is not a mainnet candidate.
        o = r.block_outcome(r.DESIGN_TPS, r.DEV, 1_000, r.SET_A.tail, ema=1 << 34)
        self.assertEqual((o.block_cost * (1 << 34)) >> 64, 13)


class ApprovedPrices(unittest.TestCase):
    """P05 as approved on 2026-11-18 (resource pricing research note)."""

    def test_unit_is_one_two_compression_tagged_hash(self):
        unit = r.REFERENCE_HASH_UNIT
        self.assertEqual(unit.ns_per_cu, r.MEASURED_NS["tagged_blake3_67"])
        self.assertEqual(unit.weight(r.MEASURED_NS["tagged_blake3_67"]), 2)  # ceil(1.5 x 1)
        self.assertEqual((unit.margin_num, unit.margin_den), (3, 2))
        for name, need, scheduled, ok in r.fit_opcodes(unit):
            with self.subTest(name):
                self.assertTrue(ok, f"{name}: needs {need}, scheduled {scheduled}")
        rows = {name: need for name, need, _, _ in r.fit_opcodes(unit)}
        self.assertEqual(rows["CHECKDATASIG Ed25519 (approved)"], 49_328)

    def test_approved_weights(self):
        self.assertEqual((r.SIG_BIP340, r.SIG_ECDSA_K1, r.SIG_P256), (210, 210, 620))
        self.assertEqual(r.SIG_ED25519, 49_400)
        self.assertEqual(r.checkdatasig_charge(2, r.SIG_ED25519), 49_400)
        self.assertEqual(r.INVOCATION_BASE, 6)
        s = r.APPROVED
        self.assertEqual((s.coin_read, s.key_read), (64, 64))
        # The state key stays at the 151 cu placeholder until it is measured.
        self.assertEqual(s.state_key(116), 151)

    def test_two_cu_per_wire_byte(self):
        tx = r.payment()
        self.assertEqual(r.APPROVED.wire_byte, 2)
        self.assertEqual(r.linear_cost(tx, r.APPROVED) - r.linear_cost(tx), tx.wire)
        self.assertEqual(r.linear_cost(tx, r.APPROVED), 1_447)
        self.assertEqual(r.APPROVED_BURN.tx_cost(1_447), 1_454)
        # P05's knee examples: a 2-in/2-out payment and a 100-input consolidation.
        self.assertEqual(r.APPROVED_BURN.tx_cost(r.linear_cost(r.payment(2, 2), r.APPROVED)), 2_377)
        consolidation = r.linear_cost(r.payment(100, 1), r.APPROVED)
        self.assertEqual(consolidation, 91_188)
        self.assertEqual(r.APPROVED_BURN.tx_cost(consolidation), 122_908)
        # A coinbase-only block costs its coinbase's cost: no envelope is
        # charged and the miner pays no byte fee K. With both, as the
        # calibration note had them, the block cost 1,438 cu and K was 37,700.
        self.assertEqual(r.coinbase_only_block(r.APPROVED_BURN), (1_143, 0))
        self.assertEqual(
            r.coinbase_only_block(r.APPROVED_BURN, s=r.APPROVED_WITH_ENVELOPE), (1_438, 37_700))

    def test_bare_key_is_not_an_address_type(self):
        # PUSH32(key) CHECKSIG is a bare-key script; addresses.md type 1 is
        # the keyhash program. No "type 1" name remains for the bare key.
        self.assertEqual(r.BARE_KEY_SCRIPT, 34)
        self.assertEqual(r.bare_key_invocation(), 34 + 2 + r.SIG_BIP340)
        for name in ("TYPE1_SCRIPT", "type1_spend", "dev_invocation_type1"):
            self.assertFalse(hasattr(r, name), name)
        # The one alias left, for the compiler's cross-check test only.
        self.assertIs(r.type1_invocation, r.bare_key_invocation)

    def test_keyhash_payment_is_the_standard_payment(self):
        # addresses.md type 1: DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG,
        # arguments [signature, x-only key]; 256 cu under the size pass.
        self.assertEqual(r.KEYHASH_SCRIPT, 37)
        self.assertEqual(r.keyhash_invocation(), 256)
        spend = r.keyhash_spend()
        self.assertEqual((spend.core, spend.full), (82, 181))
        tx = r.payment(template="keyhash")
        self.assertEqual(tx.wire, 287)
        self.assertEqual(r.linear_cost(tx, r.APPROVED), 1_529)
        self.assertEqual(r.APPROVED_BURN.tx_cost(1_529), 1_537)
        self.assertEqual(r.payment().wire, 251)  # the default stays the bare key

    def test_envelope_is_not_charged(self):
        # Owner decision 2026-12-05: C_envelope is zero and so is the miner's
        # byte fee K. It was 286 + 2F + 7N at the approved weights.
        for n, f in ((1, 1), (2, 6), (1_000, 3_000), (12_000_000, 36_000_000)):
            self.assertEqual(r.envelope_cost(n, f, r.APPROVED), 0)
            self.assertEqual(r.miner_byte_fee(200, f, 100_000, r.APPROVED), 0)
            self.assertEqual(r.envelope_cost(n, f, r.APPROVED_WITH_ENVELOPE), 286 + 2 * f + 7 * n)
        self.assertEqual(r.miner_byte_fee(200, 1, 100_000, r.APPROVED_WITH_ENVELOPE),
                         r.byte_fee(200 + 134 + 4 + 1, 100_000))
        with self.assertRaises(ValueError):
            r.envelope_cost(0, 0, r.APPROVED)
        # A block's cost is then the sum of its transactions' costs.
        outcome = r.block_outcome(1, r.APPROVED_BURN, 100_000, 0, ema=0, s=r.APPROVED)
        payment = r.APPROVED_BURN.tx_cost(r.linear_cost(r.payment(), r.APPROVED))
        coinbase = r.APPROVED_BURN.tx_cost(r.linear_cost(r.coinbase(4), r.APPROVED))
        self.assertEqual(outcome.block_cost, coinbase + outcome.txs * payment)
        self.assertEqual(outcome.coinbase_k, 0)

    def test_approved_shifts(self):
        b = r.APPROVED_BURN
        self.assertEqual((b.knee, b.w, b.e_min, b.e0, b.s_lin, b.s_quad),
                         (18, 10, 1 << 34, 1 << 34, 32, 32))

    def test_g3_threshold_under_the_moving_reference(self):
        # Formula version 2 pays T_g = 2,400,000 XPI at steady work of any size and has no
        # smallest tail. With work at a millionth of its two-year average the tail is
        # T_g / 1,000 = 2,400 XPI, and the decayed burn that would stop an empty block is
        # still about 292,000 R_0 for the approved 1,438 cu coinbase (K = 37,700 atoms).
        # Under the fixed reference (tail 1.08 XPI at POW_LIMIT work) it was 0.55 R_0.
        self.assertEqual(r.STEADY_TAIL, 2_400_000 * 10**6)
        self.assertEqual(r.DEPRESSED_TAIL, 2_400 * 10**6)
        r0 = r.SET_A.reserve
        self.assertEqual(r0, 42 * 10**18)
        d1 = r.g3_threshold(r.APPROVED_BURN, r.DEPRESSED_TAIL, 1_299, 37_700)
        self.assertTrue(357_000 < d1 / r0 < 358_000)
        d2 = r.g3_threshold(r.APPROVED_BURN, r.DEPRESSED_TAIL, 1_438, 37_700)
        self.assertTrue(291_000 < d2 / r0 < 292_000)
        # A tail at or below K pays for nothing: the guarantee is conditional on work.
        self.assertEqual(r.g3_threshold(r.APPROVED_BURN, 37_700, 1_438, 37_700), 0)


class IntegerSafety(unittest.TestCase):
    def test_precheck_makes_u128_sufficient(self):
        for burn in (r.REC_100K, r.REC_1K, r.ALTERNATIVES[0], r.DEV):
            self.assertEqual(r.precheck_threshold(burn), 1 << 64)
            b = r.integer_bounds(burn)
            self.assertLessEqual(b["product_lin_bits"], 128)
            self.assertLessEqual(b["product_quad_bits"], 128)
            self.assertGreater(b["r_at_precheck_bits"], b["max_payable_bits"])
            self.assertLessEqual(b["ema_next_max_bits"], 64)

    def test_unpayable_above_threshold(self):
        c = r.precheck_threshold(r.REC_100K)
        self.assertGreater(r.REC_100K.required(c, 0), r.MAX_PAYABLE)
        self.assertLessEqual((c - 1) * U64, U128)

    def test_largest_transaction_fits(self):
        for cap in (r.INVOCATION_CAP, r.DEV_INVOCATION_CAP):
            lin = r.linear_cost(r.max_transaction(cap))
            self.assertLessEqual(r.REC_100K.tx_cost(lin), U64)

    def test_ema_bound_holds_for_greedy_attacks(self):
        burn = r.REC_100K
        bound = r.ema_reachable_bound(burn, budget=10**15, blocks=4_000)
        # Spend the budget evenly over the last k blocks, for several k.
        for k in (1, 64, 1024, 4000):
            per = 10**15 // k
            c = r.isqrt(per << burn.s_quad)
            while burn.required(c, burn.e_min) > per:
                c -= 1 << 20
            e = burn.e0
            for _ in range(k):
                e = burn.next_ema(e, c)
            self.assertLessEqual(e, bound, k)

    def test_transaction_cost_above_u64_is_rejected(self):
        with self.assertRaises(ValueError):
            r.REC_100K.tx_cost(1 << 41)

    def test_ema_never_exceeds_the_largest_block_cost(self):
        # P05: E' <= max(E, C), so E < 2^64 whatever is issued.
        b = r.REC_100K
        for e, c in ((b.e0, 0), (b.e0, (1 << 64) - 1), (U64, 5), (12_345, 12_345)):
            self.assertLessEqual(b.next_ema(e, c), max(e, c))

    def test_ema_stays_in_u64_after_any_payable_block(self):
        b = r.REC_100K
        self.assertLessEqual(b.next_ema(U64, (1 << 64) - 1), U64)


class ResourceBudgets(unittest.TestCase):
    def test_design_load_fits_only_with_a_parallel_tree(self):
        parallel = r.design_check()
        self.assertLess(max(parallel.values()), 1.0)
        serial = r.design_check(parallel_tree=False)
        self.assertGreater(serial["tree"], 2.5)  # one thread: about 3 block intervals
        self.assertLess(r.max_tps(parallel_tree=False), r.DESIGN_TPS / 2)
        # Uncached tree levels push storage reads over budget.
        self.assertGreater(r.design_check(uncached_levels=3)["reads"], 1.0)

    def test_design_block_is_about_three_single_budgets(self):
        design = r.block_cost_at(r.DESIGN_TPS, r.REC_100K)
        per_block = r.ENVELOPE.cu_per_second * r.BLOCK_SECONDS
        # 2.98 in the calibration note, before the Coin lifespan suffix was counted.
        self.assertAlmostEqual(design / per_block, 3.02, places=2)

    def test_single_resource_worst_cases(self):
        c = r.max_block_for_budget(r.REC_100K, r.SET_A.launch)
        worst = r.worst_block_seconds(c)
        self.assertGreater(worst["bandwidth"][0], 3 * r.BLOCK_SECONDS)
        self.assertGreater(worst["cpu"][0], 2 * r.BLOCK_SECONDS)
        # Pricing Ed25519 at the target while the verifier is unchanged is far worse.
        mis = r.worst_per_cu(shapes=r.attack_shapes(r.SIG_ED25519_TARGET))["cpu"][0]
        self.assertGreater(mis * c, 50 * r.BLOCK_SECONDS)

    def test_margin_options(self):
        rows = {o.name: r.margin_row(o) for o in r.margin_options()}
        base = rows["as recommended: 1 cu per byte, (32, 32), E_min 2^34"]
        m2 = rows["byte margin 2, E_min 2^34"]
        self.assertEqual(m2["fee_design"], base["fee_design"])  # no fee cost at the design load
        self.assertLess(m2["bandwidth_s"], base["bandwidth_s"] / 1.9)
        cap = rows["separate byte budget, 4.8 GB per block"]
        self.assertEqual(cap["bandwidth_s"], r.BLOCK_SECONDS)

    def test_cpu_saturation_burn_includes_both_terms(self):
        d = r.cpu_saturation(r.REC_100K, 100_000)
        linear_only = (d["block_cost"] * r.REC_100K.e_min) >> r.REC_100K.s_lin
        self.assertGreater(d["burn_first_block"], linear_only)
        self.assertEqual(d["burn_first_block"], r.REC_100K.required(d["block_cost"], r.REC_100K.e_min))

    def test_per_key_charge_headroom(self):
        self.assertGreater(r.key_charge_headroom()["keys_margin"], 10**9)


class Scenarios(unittest.TestCase):
    def test_ema_term_is_inactive_for_the_first_day_of_a_2x_attack(self):
        self.assertGreater(r.crossing_hours(r.REC_100K, 2), 24)
        self.assertLess(r.crossing_hours(r.REC_100K, 4), 24)

    def test_design_load_converges(self):
        loads = r.scenarios(r.REC_100K, days=10)["100,000 tx/s target from genesis"]
        e = r.run_ema(r.REC_100K, loads)
        design = loads[0]
        self.assertLess(abs(e[-1] - design) / design, 0.01)

    def test_one_spike_moves_the_ema_by_about_c_over_2_to_the_w(self):
        loads = r.scenarios(r.REC_100K, days=3)["one 10x-design block on day 2"]
        e = r.run_ema(r.REC_100K, loads)
        i = r.BLOCKS_PER_DAY
        self.assertEqual(e[i] - (e[i - 1] - (e[i - 1] >> 10)), loads[i] >> 10)
        # One block at ten times the design load lifts E by under 1% of E_min.
        self.assertLess(loads[i] >> 10, r.REC_100K.e_min // 100)


if __name__ == "__main__":
    unittest.main()
