import json
import unittest

import gen_fee_vectors as vectors
import sweep_pricing as sweep


class SweepPricingTest(unittest.TestCase):
    def test_current_consolidations_match_shared_vectors(self):
        fixtures = json.loads(vectors.OUTPUT_FILE.read_text())["vectors"]
        for count in (10, 100):
            with self.subTest(count=count):
                fixture = next(
                    row for row in fixtures
                    if row["name"] == f"keyhash-consolidation-{count}in-1out"
                )
                actual = sweep.quote(count, "current", sweep.QUIET)
                self.assertEqual(actual.size, fixture["size_bytes"])
                self.assertEqual(actual.linear, fixture["cost"]["linear_cost_cu"])
                self.assertEqual(actual.cost, fixture["cost"]["transaction_cost_cu"])
                self.assertEqual(actual.fee, int(fixture["recommended_fee_atoms"]))

    def test_dust_covers_reference_spend_at_steady_quiet_prices(self):
        for scenario in (sweep.QUIET, sweep.LAUNCH, sweep.HIGH_WORK):
            with self.subTest(scenario=scenario.name):
                fee = sweep.quote(1, "current", scenario).fee
                self.assertEqual(sweep.dust(scenario.byte_index), fee)
                self.assertGreaterEqual(
                    10 * fee - sweep.quote(10, "current", scenario).fee, fee
                )

    def test_fixed_dust_does_not_track_temporary_congestion(self):
        floor = sweep.dust(sweep.CONGESTED.byte_index)
        self.assertEqual(floor, sweep.dust(sweep.QUIET.byte_index))
        self.assertGreater(sweep.quote(1, "current", sweep.CONGESTED).fee, floor)

    def test_shared_auth_charges_one_signature_and_keeps_every_coin(self):
        solo = sweep.quote(1, "current", sweep.QUIET)
        self.assertEqual(solo, sweep.quote(1, "shared", sweep.QUIET))
        latest = sweep.quote(100, "shared", sweep.QUIET)
        current = sweep.quote(100, "current", sweep.QUIET)
        self.assertEqual(current.size - latest.size, 99 * (64 - 2))
        self.assertGreater(latest.linear, 100 * sweep.COIN_WORK)
        self.assertLess(latest.fee, current.fee)
        self.assertGreater(latest.cost, latest.linear)

    def test_legal_chunks_and_optimal_price(self):
        with self.assertRaises(ValueError):
            sweep.quote(1_000, "current", sweep.QUIET)
        for scheme in sweep.SCHEMES:
            with self.subTest(scheme=scheme):
                fee, parts = sweep.cheapest_chunks(1_000, scheme, sweep.QUIET)
                self.assertEqual(sum(parts), 1_000)
                self.assertLessEqual(max(parts), sweep.MAX_INPUTS)
                self.assertEqual(fee, sum(sweep.quote(k, scheme, sweep.QUIET).fee for k in parts))
                twenty_in = sweep.quote(20, scheme, sweep.QUIET).fee
                self.assertLessEqual(fee, 50 * twenty_in)


if __name__ == "__main__":
    unittest.main()
