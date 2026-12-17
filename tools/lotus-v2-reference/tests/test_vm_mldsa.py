"""CHECKDATASIG profiles 4 (ML-DSA-44), 5 (ML-DSA-65) and 6 (ML-DSA-87):
FIPS 204, pure, with the empty context, over the 32-byte message.

The verifier is fips204.py of py-acvp-pqc, pinned in lotus_v2_reference.
It is checked here against the NIST ACVP ML-DSA-sigVer-FIPS204 cases for
the three sets (external interface, pure; vectors/mldsa/acvp_sigver_pure.json)
and against keys and signatures it made from fixed seeds
(vectors/mldsa/reference_sign.json), which the node's vendored C code
reproduces byte for byte (lotusd src/lotus_v2/test_mldsa.cpp).

In the VM: a key of the wrong size is a script error under both opcodes,
whatever the signature; a signature of any size other than the set's, the
empty one included, is false with no cryptographic check, and so is one of
that size that fails. Both forms check inline and cost the set's price.
"""

import hashlib
import json
import unittest
from pathlib import Path

from lotus_v2_reference import resources as r
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.fips204 import ML_DSA
from lotus_v2_reference.vm import MLDSA_PROFILES, VMError, decode, evaluate, number
from lotus_v2_reference.vm_cost import static_size_cost

from test_vm import ONE, ZERO

VECTORS = Path(__file__).resolve().parent.parent / "vectors" / "mldsa"
PROFILE = approved_vm_profile(max_script_bytes=10_000)


def _push(data: bytes) -> bytes:
    if not data:
        return b"\x4c\x00"
    if len(data) <= 75:
        return bytes((len(data),)) + data
    if len(data) < 253:
        return b"\x4c" + bytes((len(data),)) + data
    return b"\x4c\xfd" + len(data).to_bytes(2, "little") + data


def _run(signature: bytes, message: bytes, key: bytes, algorithm: int) -> bool:
    """CHECKDATASIG's result, compared in script, checked to agree with
    CHECKDATASIGVERIFY; a script error is raised as VMError (the same
    under both)."""
    args = (signature, message, key, number(algorithm, 16))
    try:
        evaluate(b"\xc6\x4e", args, PROFILE)
        verify = None
    except VMError as error:
        verify = str(error)
    for expected, pushed in ((True, ONE), (False, ZERO)):
        script = b"\xbd" + _push(pushed) + b"\x92\x4e"
        try:
            evaluate(script, args, PROFILE)
        except VMError as error:
            if "CHECKDATASIG" in str(error):
                if verify != str(error):
                    raise AssertionError(
                        f"CHECKDATASIGVERIFY: {verify}, CHECKDATASIG: {error}")
                raise
            continue
        if verify != (None if expected else "CHECKDATASIGVERIFY false"):
            raise AssertionError(f"CHECKDATASIGVERIFY: {verify}, CHECKDATASIG: {expected}")
        return expected
    raise AssertionError("CHECKDATASIG pushed neither true nor false")


def _key(name: str, seed: int):
    return ML_DSA(name).keygen_internal(bytes([seed]) * 32)


class FipsConformanceTests(unittest.TestCase):
    def test_acvp_sigver_pure(self):
        data = json.loads((VECTORS / "acvp_sigver_pure.json").read_text())
        valid = 0
        for t in data["tests"]:
            with self.subTest(set=t["parameterSet"], tcId=t["tcId"]):
                got = ML_DSA(t["parameterSet"]).verify(
                    bytes.fromhex(t["pk"]), bytes.fromhex(t["message"]),
                    bytes.fromhex(t["signature"]), bytes.fromhex(t["context"]))
                self.assertEqual(got, t["testPassed"], t["reason"])
                valid += t["testPassed"]
        self.assertEqual((len(data["tests"]), valid), (45, 9))

    def test_reference_signatures(self):
        data = json.loads((VECTORS / "reference_sign.json").read_text())
        self.assertEqual(len(data["tests"]), 12)
        for t in data["tests"]:
            with self.subTest(set=t["parameterSet"], xi=t["xi"]):
                scheme = ML_DSA(t["parameterSet"])
                pk, sk = scheme.keygen_internal(bytes.fromhex(t["xi"]))
                self.assertEqual(hashlib.shake_256(pk).hexdigest(32), t["pk"])
                self.assertEqual(hashlib.shake_256(sk).hexdigest(32), t["sk"])
                message = bytes.fromhex(t["message"])
                sig = scheme.sign(sk, message, b"", bytes.fromhex(t["rnd"]))
                self.assertEqual(sig.hex(), t["signature"])
                self.assertTrue(scheme.verify(pk, message, sig))


class MlDsaProfileTests(unittest.TestCase):
    def test_sizes(self):
        self.assertEqual(MLDSA_PROFILES, {4: ("ML-DSA-44", 1312, 2420),
                                          5: ("ML-DSA-65", 1952, 3309),
                                          6: ("ML-DSA-87", 2592, 4627)})

    def test_each_set_follows_the_one_rule(self):
        message = bytes(range(32))
        for algorithm, (name, key_bytes, sig_bytes) in MLDSA_PROFILES.items():
            with self.subTest(name):
                pk, sk = _key(name, algorithm)
                sig = ML_DSA(name).sign(sk, message, b"", bytes(32))
                self.assertEqual((len(pk), len(sig)), (key_bytes, sig_bytes))
                self.assertTrue(_run(sig, message, pk, algorithm))
                # Pure with the empty context: a signature with a context,
                # or of another message, or by another key, is false.
                with_ctx = ML_DSA(name).sign(sk, message, b"lotus", bytes(32))
                self.assertFalse(_run(with_ctx, message, pk, algorithm))
                flipped = bytes((message[0] ^ 1,)) + message[1:]
                self.assertFalse(_run(sig, flipped, pk, algorithm))
                other_pk, _ = _key(name, algorithm + 16)
                self.assertFalse(_run(sig, message, other_pk, algorithm))
                # Any other size is false, the empty one included.
                for wrong in (b"", bytes(64), sig[:-1], sig + b"\x00"):
                    self.assertFalse(_run(wrong, message, pk, algorithm))
                # A key of the wrong size is a script error, signature or not.
                other_sets = [bytes(size) for a, (_, size, _) in MLDSA_PROFILES.items()
                              if a != algorithm]
                for bad_key in (pk[:-1], pk + b"\x00", *other_sets, bytes(32)):
                    for signature in (b"", sig):
                        with self.assertRaisesRegex(VMError, "ML-DSA key encoding"):
                            _run(signature, message, bad_key, algorithm)
                # The message is exactly 32 bytes.
                with self.assertRaisesRegex(VMError, "message width"):
                    _run(sig, message[:31], pk, algorithm)

    def test_hint_encodings_that_are_not_canonical_are_false(self):
        # The hint section is omega index bytes then k counts. FIPS 204
        # HintBitUnpack refuses counts that decrease or pass omega, indices
        # that do not increase within a row, and nonzero padding.
        for algorithm, omega, k in ((4, 80, 4), (5, 55, 6), (6, 75, 8)):
            name = MLDSA_PROFILES[algorithm][0]
            pk, sk = _key(name, algorithm)
            message = bytes(32)
            sig = bytearray(ML_DSA(name).sign(sk, message, b"", bytes(32)))
            start = len(sig) - omega - k
            counts = list(sig[len(sig) - k:])
            with self.subTest(name, case="count above omega"):
                bad = bytearray(sig)
                bad[-1] = omega + 1
                self.assertFalse(_run(bytes(bad), message, pk, algorithm))
            if counts[-1] < omega:
                with self.subTest(name, case="nonzero padding"):
                    bad = bytearray(sig)
                    bad[start + omega - 1] = 1
                    self.assertFalse(_run(bytes(bad), message, pk, algorithm))
            if counts[0] >= 2:
                with self.subTest(name, case="repeated index"):
                    bad = bytearray(sig)
                    bad[start + 1] = bad[start]
                    self.assertFalse(_run(bytes(bad), message, pk, algorithm))
            if counts[0] >= 1:
                with self.subTest(name, case="decreasing counts"):
                    bad = bytearray(sig)
                    bad[len(sig) - k] = counts[1] + 1 if counts[1] < omega else omega
                    if bad[len(sig) - k] > counts[1]:
                        self.assertFalse(_run(bytes(bad), message, pk, algorithm))

    def test_prices(self):
        self.assertEqual(r.checkdatasig_charge(4), 730)
        self.assertEqual(r.checkdatasig_charge(5), 1_150)
        self.assertEqual(r.checkdatasig_charge(6), 2_000)
        self.assertEqual(r.checkdatasig_charge(4, verify=True), 730)
        self.assertEqual(r.checkdatasig_charge(5, verify=True), 1_150)
        self.assertEqual(r.checkdatasig_charge(6, verify=True), 2_000)
        # Selector 10 is no profile: it is priced as a nonconstant one.
        self.assertEqual(r.checkdatasig_charge(10, r.SIG_ED25519), r.SIG_ED25519)
        # A nonconstant selector still pays the dearest profile, Ed25519.
        self.assertEqual(r.checkdatasig_charge(None, r.SIG_ED25519), r.SIG_ED25519)
        self.assertEqual(r.checkdatasig_charge(None, verify=True), r.SIG_ED25519_VERIFY)

    def test_static_charge_of_the_wallet_lock(self):
        # 0 SIGHASH <key> N(alg) CHECKDATASIGVERIFY 1: the script bytes, 2
        # for each constant, 1 and 1 per started KiB of key for the key's
        # push (3, 3 and 4), 5 for SIGHASH and the set's price (the node's
        # feature_mldsa_spend.py checks the same).
        for algorithm, price in ((4, 730), (5, 1_150), (6, 2_000)):
            name, key_bytes, sig_bytes = MLDSA_PROFILES[algorithm]
            script = (b"\x00\xc2" + _push(bytes(key_bytes)) +
                      bytes((0x4e + algorithm - 1,)) + b"\xc6\x4e")
            with self.subTest(name):
                sized = static_size_cost(
                    decode(script, PROFILE), PROFILE, initial_sizes=(sig_bytes,),
                    script_length=len(script), input_count=1, output_count=1).cost
                key_push = 1 + -(-key_bytes // 1024)
                self.assertEqual(len(script) + sized,
                                 len(script) + 3 * 2 + key_push + 5 + price)


if __name__ == "__main__":
    unittest.main()
