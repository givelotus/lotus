"""C12a transaction-wide rules over ENFORCEOUTPUT records."""

import unittest

from lotus_v2_reference.deferred import (
    MAX_TX_CLAIM_PAIRS, DeferredCheckError, OutputClaim, StateAuthorization,
    check_deferred,
)
from lotus_v2_reference.encoding import Output

ROOT = bytes([0x11]) * 32
STATE = bytes([0x22]) * 32


def out(value: int, *, state: bool = False) -> Output:
    return Output(4 if state else 0, value, None, (ROOT,), ((0,),), STATE if state else None)


class DeferredTests(unittest.TestCase):
    def test_overlapping_claims_cannot_share_one_value(self):
        # Two claims of 7 on one output of 10: each fits alone, 14 > 10 together.
        with self.assertRaisesRegex(DeferredCheckError, "output-overclaimed"):
            check_deferred([OutputClaim(7, (0,)), OutputClaim(7, (0,))], [out(10)])
        # 7 + 3 = 10 fits exactly.
        check_deferred([OutputClaim(7, (0,)), OutputClaim(3, (0,))], [out(10)])

    def test_one_claim_splits_across_matching_outputs(self):
        # 7 over outputs of 3 and 4.
        check_deferred([OutputClaim(7, (0, 1))], [out(3), out(4)])
        with self.assertRaisesRegex(DeferredCheckError, "output-overclaimed"):
            check_deferred([OutputClaim(8, (0, 1))], [out(3), out(4)])

    def test_greedy_counterexample_is_feasible(self):
        # Claim 5 on {A, B} and claim 5 on {A} with A = B = 5: assigning the
        # first claim to A would strand the second; the flow assigns it to B.
        check_deferred([OutputClaim(5, (0, 1)), OutputClaim(5, (0,))], [out(5), out(5)])
        # Order of records does not matter.
        check_deferred([OutputClaim(5, (0,)), OutputClaim(5, (0, 1))], [out(5), out(5)])

    def test_zero_claims_and_no_records(self):
        check_deferred([OutputClaim(0, (0,))], [out(0)])
        check_deferred([], [out(1), out(2)])

    def test_every_state_output_needs_an_authorization(self):
        outputs = [out(1), out(1, state=True)]
        with self.assertRaisesRegex(DeferredCheckError, "state-output-unauthorized"):
            check_deferred([OutputClaim(0, (1,))], outputs)
        # Authorizing a different output does not cover it.
        with self.assertRaisesRegex(DeferredCheckError, "state-output-unauthorized"):
            check_deferred([StateAuthorization((0,))], outputs)
        check_deferred([StateAuthorization((1,)), StateAuthorization((1,))], outputs)

    def test_claim_pair_bound_is_4096_inclusive(self):
        self.assertEqual(MAX_TX_CLAIM_PAIRS, 4096)
        outputs = [out(0)] * 256
        everything = tuple(range(256))
        # 16 claims x 256 matches = 4096 pairs, zero amounts still counted.
        at_cap = [OutputClaim(0, everything)] * 16
        check_deferred(at_cap, outputs)
        with self.assertRaisesRegex(DeferredCheckError, "claim-pairs-exceeded"):
            check_deferred(at_cap + [OutputClaim(0, (0,))], outputs)

    def test_malformed_records_are_caller_errors(self):
        for bad in (OutputClaim(1, ()), OutputClaim(1, (1,)), OutputClaim(-1, (0,))):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                check_deferred([bad], [out(1)])


if __name__ == "__main__":
    unittest.main()
