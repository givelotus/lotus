"""BLS12-381 for the BLS_G1_MSM (f7) and BLS_PAIRING_CHECK (f8) opcodes.

An implementation independent of the node's: the node uses the blst library;
this one uses py_ecc's pure-Python field, curve and pairing arithmetic
(``py_ecc`` pinned in ``requirements-vm.txt``) and decodes points itself, by
the rules of ``docs/lotus/scripts.md`` (BLS12-381 opcodes), so that a
difference between the two decoders shows up as a disagreement.

Encodings (the compressed serialization of the Zcash/IETF format):

* G1: 48 bytes, big-endian x with three flag bits in the top of the first
  byte: 0x80 compressed (must be set), 0x40 infinity, 0x20 sign of y.
* G2: 96 bytes, x = c0 + c1*u written c1 then c0, each 48 bytes big-endian,
  the flags in the first byte of c1.
* The point at infinity has exactly one encoding: 0xc0 then zeros.
* Every coordinate is below p; every point is on the curve and in the
  prime-order subgroup.
* Scalars: exactly 32 bytes, unsigned little-endian, below r.
"""

from __future__ import annotations

from typing import Optional, Sequence, Tuple

from py_ecc.bls.point_compression import modular_squareroot_in_FQ2
from py_ecc.optimized_bls12_381 import (
    FQ,
    FQ2,
    FQ12,
    Z1,
    add,
    b,
    b2,
    curve_order,
    field_modulus,
    is_inf,
    multiply,
    normalize,
)
from py_ecc.optimized_bls12_381.optimized_pairing import (
    final_exponentiate,
    miller_loop,
)

P = field_modulus
R = curve_order
G1_BYTES = 48
G2_BYTES = 96
SCALAR_BYTES = 32
MSM_MAX_TERMS = 64
PAIRING_MAX_PAIRS = 16
INFINITY_G1 = bytes([0xC0]) + bytes(47)
INFINITY_G2 = bytes([0xC0]) + bytes(95)

FLAG_COMPRESSED = 0x80
FLAG_INFINITY = 0x40
FLAG_SIGN = 0x20
HALF_P = (P - 1) // 2


class BlsError(ValueError):
    """An operand that is not a valid encoding (a script error)."""


def _fq_sqrt(value: int) -> Optional[int]:
    # p = 3 mod 4.
    root = pow(value, (P + 1) // 4, P)
    return root if root * root % P == value % P else None


def _split_flags(data: bytes) -> Tuple[int, bytes]:
    flags = data[0] & 0xE0
    return flags, bytes([data[0] & 0x1F]) + data[1:]


def _check_infinity(flags: int, rest: bytes) -> bool:
    """Returns True for the canonical infinity, raises for a malformed one."""
    if not flags & FLAG_INFINITY:
        return False
    if flags != FLAG_COMPRESSED | FLAG_INFINITY or any(rest):
        raise BlsError("noncanonical point at infinity")
    return True


def decode_g1(data: bytes):
    """A py_ecc G1 point, after every check; BlsError otherwise."""
    if len(data) != G1_BYTES:
        raise BlsError("G1 point length")
    flags, rest = _split_flags(data)
    if not flags & FLAG_COMPRESSED:
        raise BlsError("G1 point not compressed")
    if _check_infinity(flags, rest):
        return Z1
    x = int.from_bytes(rest, "big")
    if x >= P:
        raise BlsError("G1 x not below p")
    y = _fq_sqrt((x * x * x + 4) % P)
    if y is None:
        raise BlsError("G1 point not on the curve")
    if (y > HALF_P) != bool(flags & FLAG_SIGN):
        y = P - y
    point = (FQ(x), FQ(y), FQ(1))
    if not is_inf(multiply(point, R)):
        raise BlsError("G1 point not in the subgroup")
    return point


def _fq2_larger(y: FQ2) -> bool:
    c0, c1 = (int(c) for c in y.coeffs)
    if c1:
        return c1 > HALF_P
    return c0 > HALF_P


def decode_g2(data: bytes):
    if len(data) != G2_BYTES:
        raise BlsError("G2 point length")
    flags, rest = _split_flags(data)
    if not flags & FLAG_COMPRESSED:
        raise BlsError("G2 point not compressed")
    if _check_infinity(flags, rest):
        return (FQ2([1, 0]), FQ2([1, 0]), FQ2([0, 0]))
    c1 = int.from_bytes(rest[:48], "big")
    c0 = int.from_bytes(rest[48:], "big")
    if c0 >= P or c1 >= P:
        raise BlsError("G2 x not below p")
    x = FQ2([c0, c1])
    y = modular_squareroot_in_FQ2(x ** 3 + b2)
    if y is None:
        raise BlsError("G2 point not on the curve")
    if _fq2_larger(y) != bool(flags & FLAG_SIGN):
        y = -y
    point = (x, y, FQ2([1, 0]))
    if not is_inf(multiply(point, R)):
        raise BlsError("G2 point not in the subgroup")
    return point


def encode_g1(point) -> bytes:
    if is_inf(point):
        return INFINITY_G1
    x, y = (int(c) for c in normalize(point))
    out = bytearray(x.to_bytes(48, "big"))
    out[0] |= FLAG_COMPRESSED | (FLAG_SIGN if y > HALF_P else 0)
    return bytes(out)


def encode_g2(point) -> bytes:
    if is_inf(point):
        return INFINITY_G2
    x, y = normalize(point)
    c0, c1 = (int(c) for c in x.coeffs)
    out = bytearray(c1.to_bytes(48, "big") + c0.to_bytes(48, "big"))
    out[0] |= FLAG_COMPRESSED | (FLAG_SIGN if _fq2_larger(y) else 0)
    return bytes(out)


def decode_scalar(data: bytes) -> int:
    if len(data) != SCALAR_BYTES:
        raise BlsError("scalar length")
    value = int.from_bytes(data, "little")
    if value >= R:
        raise BlsError("scalar not below r")
    return value


def g1_msm(terms: Sequence[Tuple[bytes, bytes]]) -> bytes:
    """sum(s_i * P_i) compressed; every term is checked first."""
    decoded = [(decode_g1(p), decode_scalar(s)) for p, s in terms]
    total = Z1
    for point, scalar in decoded:
        total = add(total, multiply(point, scalar))
    return encode_g1(total)


def pairing_check(pairs: Sequence[Tuple[bytes, bytes]]) -> bool:
    """Whether prod e(P_i, Q_i) == 1; every point is checked first."""
    decoded = [(decode_g1(p), decode_g2(q)) for p, q in pairs]
    acc = FQ12.one()
    for p, q in decoded:
        if is_inf(p) or is_inf(q):
            continue
        acc = acc * miller_loop(q, p, final_exponentiate=False)
    return final_exponentiate(acc) == FQ12.one()


__all__ = [
    "BlsError",
    "G1_BYTES",
    "G2_BYTES",
    "INFINITY_G1",
    "INFINITY_G2",
    "MSM_MAX_TERMS",
    "PAIRING_MAX_PAIRS",
    "P",
    "R",
    "SCALAR_BYTES",
    "decode_g1",
    "decode_g2",
    "decode_scalar",
    "encode_g1",
    "encode_g2",
    "g1_msm",
    "pairing_check",
]
