#!/usr/bin/env python3
"""Shared BLS12-381 vectors for BLS_G1_MSM (f7) and BLS_PAIRING_CHECK (f8).

Writes ``bls12_381_vectors.json`` beside this file. The node copies it to
``src/lotus_v2/bls_test/bls12_381_vectors.json`` and checks blst against it;
the reference model checks its own py_ecc implementation against it.

Sources, adapted to the opcodes' encodings (compressed points, 32-byte
little-endian scalars below r):

* EIP-2537 vectors as shipped by go-ethereum, commit
  6d3db943b561b39ee09c654c0d3c877d68a796b1, ``core/vm/testdata/precompiles/``
  ``blsG1MultiExp.json`` (sha256 b2603f68...a63bd392c555cac... see
  UPSTREAM below), ``blsPairing.json``, ``fail-blsG1MultiExp.json`` and
  ``fail-blsPairing.json``. Uncompressed inputs are compressed; big-endian
  scalars become little-endian. A multiplication whose scalar is not below r
  becomes an error vector (the precompile reduces; the opcode refuses), and
  one with more than 64 terms is left out (the opcode's limit). Failure
  vectors whose point is off the curve cannot be written compressed (the
  compressed form carries no y) and are left out; the others are kept.
  Every expected value given upstream is checked against py_ecc here, so the
  two disagreeing stops the generator.
* Ethereum consensus BLS vectors, ethereum/bls12-381-tests release v0.1.2,
  ``bls_tests_json.tar.gz``: every ``deserialization_G1`` and
  ``deserialization_G2`` case as is, and every ``verify`` case rewritten as
  the pairing product e(pk, H(m)) * e(-G1, sig) with H the Ethereum
  hash-to-G2 (DST ``BLS_SIG_BLS12381G2_XMD:SHA-256_SSWU_RO_POP_``). The
  expected value is the opcode's answer, not BLS ``Verify``'s: the opcode
  accepts the point at infinity, so the infinity-key case is true here.
* Adversarial cases made here: points on the curve outside the subgroup,
  small-order points on E1 and on the twist E2, x >= p in each coordinate,
  every flag combination, wrong lengths, infinity in every position, the
  scalar edges 0, 1, r-1, r, r+1 and 2^256-1, cancelling and repeated terms.

Run: ``python gen_bls12_381_vectors.py <dir with the upstream files>``.
"""

from __future__ import annotations

import hashlib
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from hashlib import sha256  # noqa: E402
from py_ecc.bls.hash_to_curve import hash_to_G2  # noqa: E402
from py_ecc.optimized_bls12_381 import (  # noqa: E402
    FQ,
    FQ2,
    G1,
    G2,
    Z1,
    add,
    b2,
    is_inf,
    is_on_curve,
    multiply,
    neg,
)

from lotus_v2_reference import bls12_381 as bls  # noqa: E402

UPSTREAM = {
    "blsG1MultiExp.json": "b2603f681b9695e6ceb3cc7562c3c922b6db709882c26e84050774c0db7ce33a",
    "blsPairing.json": "163ca9fe1345bd310afe399350b008e2e649e2e0539caca5fb4e7281e1896f85",
    "fail-blsG1MultiExp.json": "68d9429031d410a16493dc13e0be795dd0ff603609dfc943f016c4b85438ce36",
    "fail-blsPairing.json": "438333fb984ac7adef12bfad2d797f32d7c2480f8eaacf21bed16ae22453bf79",
    "bls_tests_json.tar.gz": "0dc1dfabfa7b3e0f8e8029f9cb2bb8733597526fa085b18f160d2c4eb0b448bc",
}
DST = b"BLS_SIG_BLS12381G2_XMD:SHA-256_SSWU_RO_POP_"
P, R = bls.P, bls.R
MSM_LIMIT = 64
PAIRING_LIMIT = 16


def le(n: int) -> str:
    return n.to_bytes(32, "little").hex()


def g1(point) -> str:
    return bls.encode_g1(point).hex()


def g2(point) -> str:
    return bls.encode_g2(point).hex()


def raw_g1(x: int, y_sign: int, extra_flags: int = 0) -> str:
    out = bytearray(x.to_bytes(48, "big"))
    out[0] |= 0x80 | (0x20 if y_sign else 0) | extra_flags
    return out.hex()


def eip_fp(data: bytes) -> int:
    assert len(data) == 64 and not any(data[:16])
    return int.from_bytes(data[16:], "big")


def eip_g1(data: bytes):
    x, y = eip_fp(data[:64]), eip_fp(data[64:])
    if x == 0 and y == 0:
        return Z1
    return (FQ(x), FQ(y), FQ(1))


def eip_g2(data: bytes):
    xs = [eip_fp(data[i:i + 64]) for i in range(0, 256, 64)]
    if not any(xs):
        return (FQ2([1, 0]), FQ2([1, 0]), FQ2([0, 0]))
    return (FQ2([xs[0], xs[1]]), FQ2([xs[2], xs[3]]), FQ2([1, 0]))


def in_subgroup(point) -> bool:
    return is_inf(multiply(point, R))


def compress_any_g1(point) -> str:
    """Compressed bytes of any curve point, subgroup or not."""
    x, y = (int(c) for c in (point[0] / point[2], point[1] / point[2]))
    return raw_g1(x, y > bls.HALF_P)


def compress_any_g2(point) -> str:
    x, y = point[0] / point[2], point[1] / point[2]
    c0, c1 = (int(c) for c in x.coeffs)
    out = bytearray(c1.to_bytes(48, "big") + c0.to_bytes(48, "big"))
    out[0] |= 0x80 | (0x20 if bls._fq2_larger(y) else 0)
    return out.hex()


def point_of_order(point, group_order: int, order: int):
    """A point of exactly `order` (a prime) in <point>, or None."""
    rest = group_order
    while rest % order == 0:
        rest //= order
    q = multiply(point, rest)
    if is_inf(q):
        return None
    while not is_inf(multiply(q, order)):
        q = multiply(q, order)
    return q


def decode_cases(upstream: Path):
    g1_cases, g2_cases = [], []
    for kind, out in (("G1", g1_cases), ("G2", g2_cases)):
        for path in sorted((upstream / "cons" / f"deserialization_{kind}").glob("*.json")):
            case = json.loads(path.read_text())
            hexed = case["input"]["pubkey" if kind == "G1" else "signature"]
            out.append({"name": f"eth-consensus/{path.stem}", "point": hexed.removeprefix("0x"),
                        "valid": bool(case["output"])})
    rng = random.Random(381)
    # Points on E1 outside G1: any x with x^3 + 4 square, kept unless it is
    # (by chance) in the subgroup. Cofactor of E1 = 3 * 11^2 * 10177^2 *
    # 859267^2 * 52437899^2; the small-order points below are made by
    # multiplying by (cofactor * r) / order.
    h1 = 0x396C8C005555E1568C00AAAB0000AAAB
    found = 0
    x = 1
    while found < 8:
        x += 1
        y = bls._fq_sqrt((x ** 3 + 4) % P)
        if y is None:
            continue
        point = (FQ(x), FQ(y), FQ(1))
        if in_subgroup(point):
            continue
        g1_cases.append({"name": f"adversarial/on-curve-not-in-subgroup-x{x}",
                         "point": compress_any_g1(point), "valid": False})
        for order in (3, 11):
            if any(c["name"] == f"adversarial/order-{order}-point-on-E1" for c in g1_cases):
                continue
            small = point_of_order(point, h1 * R, order)
            if small is not None:
                assert is_inf(multiply(small, order))
                g1_cases.append({"name": f"adversarial/order-{order}-point-on-E1",
                                 "point": compress_any_g1(small), "valid": False})
        found += 1
    x = 1
    while True:
        x += 1
        if bls._fq_sqrt((x ** 3 + 4) % P) is None:
            g1_cases.append({"name": "adversarial/x-not-on-curve", "point": raw_g1(x, 0),
                             "valid": False})
            break
    gen = bls.encode_g1(G1)
    gx = int.from_bytes(bytes([gen[0] & 0x1F]) + gen[1:], "big")
    g1_cases += [
        {"name": "adversarial/generator", "point": gen.hex(), "valid": True},
        {"name": "adversarial/generator-negated", "point": g1(neg(G1)), "valid": True},
        {"name": "adversarial/generator-uncompressed-flag", "point": (bytes([gen[0] & 0x7F]) + gen[1:]).hex(), "valid": False},
        {"name": "adversarial/generator-infinity-flag", "point": (bytes([gen[0] | 0x40]) + gen[1:]).hex(), "valid": False},
        {"name": "adversarial/x-plus-p", "point": None, "valid": False},
        {"name": "adversarial/x-equal-p", "point": raw_g1(P, 0), "valid": False},
        {"name": "adversarial/infinity-with-sign", "point": "e0" + "00" * 47, "valid": False},
        {"name": "adversarial/infinity-uncompressed", "point": "40" + "00" * 47, "valid": False},
        {"name": "adversarial/zero-bytes", "point": "00" * 48, "valid": False},
        {"name": "adversarial/x-zero-y-two", "point": raw_g1(0, 0), "valid": False},
        {"name": "adversarial/short", "point": gen.hex()[:-2], "valid": False},
        {"name": "adversarial/long", "point": gen.hex() + "00", "valid": False},
        {"name": "adversarial/empty", "point": "", "valid": False},
    ]
    # x + p still fits in 381 bits only if x < 2^381 - p.
    xp = gx + P
    g1_cases[[c["name"] for c in g1_cases].index("adversarial/x-plus-p")]["point"] = (
        raw_g1(xp, 0) if xp < 2 ** 381 else raw_g1(P + 1, 0))

    # G2: points on E2 outside G2, small-order points on the twist.
    h2 = int("5d543a95414e7f1091d50792876a202cd91de4547085abaa68a205b2e5a7ddfa628f1cb4d9e82ef21537e293a6691ae1616ec6e786f0c70cf1c38e31c7238e5", 16)
    from py_ecc.bls.point_compression import modular_squareroot_in_FQ2
    found = 0
    c0 = 0
    while found < 4:
        c0 += 1
        xx = FQ2([c0, 1])
        yy = modular_squareroot_in_FQ2(xx ** 3 + b2)
        if yy is None:
            if found == 0 and not any(c["name"] == "adversarial/x-not-on-twist" for c in g2_cases):
                out = bytearray((1).to_bytes(48, "big") + c0.to_bytes(48, "big"))
                out[0] |= 0x80
                g2_cases.append({"name": "adversarial/x-not-on-twist", "point": out.hex(), "valid": False})
            continue
        point = (xx, yy, FQ2([1, 0]))
        assert is_on_curve(point, b2)
        if in_subgroup(point):
            continue
        g2_cases.append({"name": f"adversarial/on-twist-not-in-subgroup-c0-{c0}",
                         "point": compress_any_g2(point), "valid": False})
        for order in (13, 23):
            if any(c["name"] == f"adversarial/order-{order}-point-on-E2" for c in g2_cases):
                continue
            small = point_of_order(point, h2 * R, order)
            if small is not None:
                assert is_inf(multiply(small, order))
                g2_cases.append({"name": f"adversarial/order-{order}-point-on-E2",
                                 "point": compress_any_g2(small), "valid": False})
        found += 1
    gen2 = bls.encode_g2(G2)
    def g2_with_coords(c1: int, c0: int, sign: int = 0) -> str:
        out = bytearray(c1.to_bytes(48, "big") + c0.to_bytes(48, "big"))
        out[0] |= 0x80 | (0x20 if sign else 0)
        return out.hex()
    x2c1 = int.from_bytes(bytes([gen2[0] & 0x1F]) + gen2[1:48], "big")
    x2c0 = int.from_bytes(gen2[48:], "big")
    g2_cases += [
        {"name": "adversarial/generator", "point": gen2.hex(), "valid": True},
        {"name": "adversarial/generator-negated", "point": g2(neg(G2)), "valid": True},
        {"name": "adversarial/c0-plus-p", "point": g2_with_coords(x2c1, x2c0 + P), "valid": False},
        {"name": "adversarial/c1-equal-p", "point": g2_with_coords(P, x2c0), "valid": False},
        {"name": "adversarial/c0-equal-p", "point": g2_with_coords(x2c1, P), "valid": False},
        {"name": "adversarial/uncompressed-flag", "point": (bytes([gen2[0] & 0x7F]) + gen2[1:]).hex(), "valid": False},
        {"name": "adversarial/infinity-with-sign", "point": "e0" + "00" * 95, "valid": False},
        {"name": "adversarial/infinity-nonzero-c0", "point": "c0" + "00" * 94 + "01", "valid": False},
        {"name": "adversarial/g1-generator-as-g2", "point": gen.hex(), "valid": False},
        {"name": "adversarial/short", "point": gen2.hex()[:-2], "valid": False},
    ]
    for case in g1_cases:
        assert case["valid"] == valid_g1(case["point"]), case["name"]
    for case in g2_cases:
        assert case["valid"] == valid_g2(case["point"]), case["name"]
    return g1_cases, g2_cases


def valid_g1(hexed: str) -> bool:
    try:
        bls.decode_g1(bytes.fromhex(hexed))
        return True
    except bls.BlsError:
        return False


def valid_g2(hexed: str) -> bool:
    try:
        bls.decode_g2(bytes.fromhex(hexed))
        return True
    except bls.BlsError:
        return False


def msm_result(terms):
    try:
        return {"result": bls.g1_msm([(bytes.fromhex(p), bytes.fromhex(s)) for p, s in terms]).hex()}
    except bls.BlsError as e:
        return {"error": str(e)}


def pairing_result(pairs):
    try:
        return {"result": bls.pairing_check([(bytes.fromhex(p), bytes.fromhex(q)) for p, q in pairs])}
    except bls.BlsError as e:
        return {"error": str(e)}


def msm_cases(upstream: Path, g1_bad):
    out = []
    for case in json.loads((upstream / "blsG1MultiExp.json").read_text()):
        raw = bytes.fromhex(case["Input"])
        k = len(raw) // 160
        if k > MSM_LIMIT:
            continue
        terms = []
        reduced = True
        for i in range(k):
            chunk = raw[160 * i:160 * (i + 1)]
            point = eip_g1(chunk[:128])
            scalar = int.from_bytes(chunk[128:], "big")
            if scalar >= R:
                reduced = False
            terms.append((g1(point), scalar.to_bytes(32, "little").hex() if scalar < 2 ** 256 else None))
        entry = {"name": f"eip-2537/{case['Name']}", "terms": [list(t) for t in terms]}
        entry.update(msm_result(terms))
        if reduced:
            expected = g1(eip_g1(bytes.fromhex(case["Expected"])))
            assert entry.get("result") == expected, case["Name"]
        else:
            assert "error" in entry, case["Name"]
        out.append(entry)
    for case in json.loads((upstream / "fail-blsG1MultiExp.json").read_text()):
        raw = bytes.fromhex(case["Input"])
        if len(raw) == 0 or len(raw) % 160:
            continue  # a framing error; the opcode frames by stack items
        if "not on curve" in case["ExpectedError"] or "top bytes" in case["ExpectedError"]:
            continue  # not expressible in the compressed form
        terms = []
        for i in range(len(raw) // 160):
            chunk = raw[160 * i:160 * (i + 1)]
            x = int.from_bytes(chunk[:64], "big")
            y = int.from_bytes(chunk[64:128], "big")
            if x >= P:
                point = raw_g1(x, 0) if x < 2 ** 381 else raw_g1(P, 0)
            elif y >= P:
                terms = None  # only y is out of range: no compressed form
                break
            else:
                point = compress_any_g1((FQ(x), FQ(y), FQ(1)))
            terms.append([point, int.from_bytes(chunk[128:], "big").to_bytes(32, "little").hex()])
        if terms is None:
            continue
        entry = {"name": f"eip-2537/{case['Name']}", "terms": terms}
        entry.update(msm_result(terms))
        assert "error" in entry, case["Name"]
        out.append(entry)
    rng = random.Random(2537)
    gen = g1(G1)
    some = [g1(multiply(G1, rng.randrange(1, R))) for _ in range(8)]
    edges = {"zero": 0, "one": 1, "r-1": R - 1, "high-bits": R - 2 ** 200}
    for name, s in edges.items():
        out.append({"name": f"adversarial/scalar-{name}", "terms": [[gen, le(s)]]})
    for name, s in {"r": R, "r+1": R + 1, "2^256-1": 2 ** 256 - 1}.items():
        out.append({"name": f"adversarial/scalar-{name}", "terms": [[gen, le(s)]]})
    out += [
        {"name": "adversarial/scalar-31-bytes", "terms": [[gen, "01" + "00" * 30]]},
        {"name": "adversarial/scalar-33-bytes", "terms": [[gen, "01" + "00" * 32]]},
        {"name": "adversarial/point-cancels", "terms": [[gen, le(5)], [g1(neg(G1)), le(5)]]},
        {"name": "adversarial/repeated-point", "terms": [[some[0], le(3)], [some[0], le(4)], [some[0], le(R - 7)]]},
        {"name": "adversarial/repeated-point-doubles", "terms": [[some[1], le(1)], [some[1], le(1)]]},
        {"name": "adversarial/infinity-term", "terms": [[bls.INFINITY_G1.hex(), le(9)], [gen, le(2)]]},
        {"name": "adversarial/all-infinity", "terms": [[bls.INFINITY_G1.hex(), le(9)], [bls.INFINITY_G1.hex(), le(R - 1)]]},
        {"name": "adversarial/all-zero-scalars", "terms": [[gen, le(0)], [some[2], le(0)]]},
        {"name": "adversarial/sixty-four-terms", "terms": [[some[i % 8], le(rng.randrange(R))] for i in range(64)]},
        {"name": "adversarial/sixty-four-max-scalars", "terms": [[some[i % 8], le(R - 1 - i)] for i in range(64)]},
        {"name": "adversarial/bad-point-last", "terms": [[gen, le(1)], [g1_bad, le(1)]]},
        {"name": "adversarial/bad-scalar-first", "terms": [[gen, le(R)], [g1_bad, le(1)]]},
    ]
    for entry in out:
        if "result" not in entry and "error" not in entry:
            entry.update(msm_result(entry["terms"]))
    return out


def pairing_cases(upstream: Path, g1_bad, g2_bad):
    out = []
    for case in json.loads((upstream / "blsPairing.json").read_text()):
        raw = bytes.fromhex(case["Input"])
        pairs = [[g1(eip_g1(raw[384 * i:384 * i + 128])), g2(eip_g2(raw[384 * i + 128:384 * (i + 1)]))]
                 for i in range(len(raw) // 384)]
        entry = {"name": f"eip-2537/{case['Name']}", "pairs": pairs}
        entry.update(pairing_result(pairs))
        assert entry.get("result") == (int(case["Expected"], 16) == 1), case["Name"]
        out.append(entry)
    for case in json.loads((upstream / "fail-blsPairing.json").read_text()):
        if "subgroup" not in case["ExpectedError"]:
            continue  # length, top-byte and off-curve errors are not expressible
        raw = bytes.fromhex(case["Input"])
        pairs = []
        for i in range(len(raw) // 384):
            a = eip_g1(raw[384 * i:384 * i + 128])
            b_ = eip_g2(raw[384 * i + 128:384 * (i + 1)])
            pairs.append([compress_any_g1(a) if not is_inf(a) else bls.INFINITY_G1.hex(),
                          compress_any_g2(b_) if not is_inf(b_) else bls.INFINITY_G2.hex()])
        entry = {"name": f"eip-2537/{case['Name']}", "pairs": pairs}
        entry.update(pairing_result(pairs))
        assert "error" in entry, case["Name"]
        out.append(entry)
    for path in sorted((upstream / "cons" / "verify").glob("*.json")):
        case = json.loads(path.read_text())["input"]
        pk = case["pubkey"].removeprefix("0x")
        sig = case["signature"].removeprefix("0x")
        msg = bytes.fromhex(case["message"].removeprefix("0x"))
        pairs = [[pk, g2(hash_to_G2(msg, DST, sha256))], [g1(neg(G1)), sig]]
        entry = {"name": f"eth-consensus/{path.stem}", "pairs": pairs}
        entry.update(pairing_result(pairs))
        out.append(entry)
    inf1, inf2 = bls.INFINITY_G1.hex(), bls.INFINITY_G2.hex()
    gen1, gen2 = g1(G1), g2(G2)
    out += [
        {"name": "adversarial/g1-infinity", "pairs": [[inf1, gen2]]},
        {"name": "adversarial/g2-infinity", "pairs": [[gen1, inf2]]},
        {"name": "adversarial/both-infinity", "pairs": [[inf1, inf2]]},
        {"name": "adversarial/generators", "pairs": [[gen1, gen2]]},
        {"name": "adversarial/generator-and-negation", "pairs": [[gen1, gen2], [g1(neg(G1)), gen2]]},
        {"name": "adversarial/bilinear", "pairs": [[g1(multiply(G1, 7)), g2(multiply(G2, 11))], [g1(neg(multiply(G1, 77))), gen2]]},
        {"name": "adversarial/bilinear-off-by-one", "pairs": [[g1(multiply(G1, 7)), g2(multiply(G2, 11))], [g1(neg(multiply(G1, 76))), gen2]]},
        {"name": "adversarial/infinity-pair-among-valid", "pairs": [[gen1, gen2], [inf1, gen2], [g1(neg(G1)), gen2], [gen1, inf2]]},
        {"name": "adversarial/bad-g1-after-infinity", "pairs": [[inf1, gen2], [g1_bad, gen2]]},
        {"name": "adversarial/bad-g2-with-infinity-g1", "pairs": [[inf1, g2_bad]]},
        {"name": "adversarial/sixteen-pairs", "pairs": [[gen1, gen2]] * 8 + [[g1(neg(G1)), gen2]] * 8},
        {"name": "adversarial/g2-in-g1-slot", "pairs": [[gen2, gen1]]},
    ]
    for entry in out:
        if "result" not in entry and "error" not in entry:
            entry.update(pairing_result(entry["pairs"]))
    return out


def main() -> None:
    upstream = Path(sys.argv[1])
    for name, digest in UPSTREAM.items():
        actual = hashlib.sha256((upstream / name).read_bytes()).hexdigest()
        if actual != digest:
            raise SystemExit(f"{name}: sha256 {actual}, expected {digest}")
    g1_cases, g2_cases = decode_cases(upstream)
    g1_bad = next(c["point"] for c in g1_cases if c["name"].startswith("adversarial/on-curve-not-in-subgroup"))
    g2_bad = next(c["point"] for c in g2_cases if c["name"].startswith("adversarial/on-twist-not-in-subgroup"))
    doc = {
        "schema": "lotus/bls12-381-vectors/1",
        "description": "Generated by tools/lotus-v2-reference/vectors/gen_bls12_381_vectors.py; "
                       "see its docstring for sources and adaptation.",
        "upstream_sha256": UPSTREAM,
        "decode_g1": g1_cases,
        "decode_g2": g2_cases,
        "msm": msm_cases(upstream, g1_bad),
        "pairing": pairing_cases(upstream, g1_bad, g2_bad),
    }
    (HERE / "bls12_381_vectors.json").write_text(json.dumps(doc, indent=1) + "\n")
    print({k: len(v) for k, v in doc.items() if isinstance(v, list)})


if __name__ == "__main__":
    main()
