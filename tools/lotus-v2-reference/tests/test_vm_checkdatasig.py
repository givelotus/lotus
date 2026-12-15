"""CHECKDATASIG's result rule, as the node has it (owner decision 2026-12-15).

Under every algorithm: a malformed key is a script error whatever the
signature; an empty signature pushes false with no cryptographic check; a
non-empty signature that is not 64 bytes is a script error; a 64-byte
signature that fails is a script error (NULLFAIL); one that verifies pushes
true. A script can therefore observe false only for an empty signature.
"""

import hashlib
import unittest

from lotus_v2_reference.vm import (
    _ED_B, _ED_L, _P256, _SECP256K1, VMError, _ed_mul, evaluate, number,
)

from test_vm import ONE, PROFILE, ZERO

try:
    import coincurve
except ImportError:  # pragma: no cover - the requirements pin it
    coincurve = None


def _push(data: bytes) -> bytes:
    return bytes((len(data),)) + data if data else b"\x4c\x00"


def _run(signature: bytes, message: bytes, key: bytes, algorithm: int) -> bool:
    """The pushed result, or VMError. The result is compared in script."""
    args = (signature, message, key, number(algorithm, 16))
    for expected, pushed in ((True, ONE), (False, ZERO)):
        script = b"\xbd" + _push(pushed) + b"\x92\x4e"
        try:
            evaluate(script, args, PROFILE)
            return expected
        except VMError as error:
            if "CHECKDATASIG" in str(error):
                raise
    raise AssertionError("CHECKDATASIG pushed neither true nor false")


def _ed_encode(point) -> bytes:
    x, y = point
    return (y | ((x & 1) << 255)).to_bytes(32, "little")


def _ed_sign(secret: int, nonce: int, message: bytes) -> tuple[bytes, bytes]:
    public = _ed_encode(_ed_mul(secret, _ED_B))
    commitment = _ed_encode(_ed_mul(nonce, _ED_B))
    challenge = int.from_bytes(hashlib.sha512(
        commitment + public + message).digest(), "little") % _ED_L
    scalar = (nonce + challenge * secret) % _ED_L
    return commitment + scalar.to_bytes(32, "little"), public


# RFC 6979 A.2.5 (P-256, SHA-256, message "test"), s already low.
_P256_KEY = bytes.fromhex(
    "0360fed4ba255a9d31c961eb74c6356d68c049b8923b61fa6ce669622e60f29fb6")
_P256_MSG = hashlib.sha256(b"test").digest()
_P256_SIG = bytes.fromhex(
    "f1abb023518351cd71d881567b1ea663ed3efcf6c5132b354f28d3b0b7d38367"
    "019f4113742a2b14bd25926b49c649155f267e60d3814b4c0cc84250e46f0083")


def _cases():
    """(name, algorithm, valid signature, message, key, malformed key)."""
    message = bytes(range(32))
    ed_sig, ed_key = _ed_sign(0x1234567, 0x7654321, message)
    cases = [
        ("P-256", 1, _P256_SIG, _P256_MSG, _P256_KEY,
         b"\x02" + _P256.p.to_bytes(32, "big")),
        ("Ed25519", 2, ed_sig, message, ed_key,
         (2**255 - 19).to_bytes(32, "little")),
    ]
    if coincurve is not None:
        secret = coincurve.PrivateKey(bytes(31) + b"\x07")
        cases.append(("BIP340", 0, secret.sign_schnorr(message), message,
                      secret.public_key_xonly.format(),
                      (2**256 - 2**32 - 977).to_bytes(32, "big")))
        der = secret.sign(message, hasher=None)
        r_len = der[3]
        r = int.from_bytes(der[4:4 + r_len], "big")
        s = int.from_bytes(der[6 + r_len:], "big")
        cases.append(("secp256k1 ECDSA", 3,
                      r.to_bytes(32, "big") + s.to_bytes(32, "big"), message,
                      secret.public_key.format(),
                      b"\x02" + _SECP256K1.p.to_bytes(32, "big")))
    return cases


class CheckDataSigRuleTests(unittest.TestCase):
    def test_every_algorithm_follows_the_one_rule(self):
        cases = _cases()
        self.assertEqual(len(cases), 4 if coincurve is not None else 2)
        for name, algorithm, sig, msg, key, bad_key in cases:
            with self.subTest(name):
                self.assertTrue(_run(sig, msg, key, algorithm))
                # Empty: false, no cryptographic check.
                self.assertFalse(_run(b"", msg, key, algorithm))
                # A correctly sized signature that fails is NULLFAIL.
                flipped = bytes((msg[0] ^ 1,)) + msg[1:]
                with self.assertRaisesRegex(VMError, "NULLFAIL"):
                    _run(sig, flipped, key, algorithm)
                with self.assertRaisesRegex(VMError, "NULLFAIL"):
                    _run(bytes(64), msg, key, algorithm)
                # Any other size is a script error.
                for wrong in (sig[:63], sig + b"\x00", b"\x00"):
                    with self.assertRaisesRegex(VMError, "width"):
                        _run(wrong, msg, key, algorithm)
                # A malformed key is a script error, even with no signature.
                for signature in (b"", sig):
                    with self.assertRaisesRegex(VMError, "key encoding"):
                        _run(signature, msg, bad_key, algorithm)
                # The message is exactly 32 bytes, signature or not.
                for signature in (b"", sig):
                    with self.assertRaisesRegex(VMError, "message width"):
                        _run(signature, msg[:31], key, algorithm)

    def test_a_canonical_torsion_key_is_false_only_when_empty(self):
        # 32 zero bytes decode to a point of small order: a well-formed key,
        # so an empty signature is false and any 64-byte one is NULLFAIL.
        self.assertFalse(_run(b"", bytes(32), bytes(32), 2))
        with self.assertRaisesRegex(VMError, "NULLFAIL"):
            _run(bytes(64), bytes(32), bytes(32), 2)

    def test_high_s_is_nullfail(self):
        r, s = _P256_SIG[:32], int.from_bytes(_P256_SIG[32:], "big")
        high = r + (_P256.n - s).to_bytes(32, "big")
        with self.assertRaisesRegex(VMError, "NULLFAIL"):
            _run(high, _P256_MSG, _P256_KEY, 1)


if __name__ == "__main__":
    unittest.main()
