#!/usr/bin/env python3
"""Writes kzg-fixture.json: one KZG opening on BLS12-381.

A toy setup (tau drawn from a fixed seed, so anyone can forge openings for
it; a real deployment uses a ceremony's powers of tau), a degree-7
polynomial f, its commitment C = [f(tau)]1, an evaluation point z, the value
y = f(z) and the opening proof pi = [(f(tau) - y) / (tau - z)]1.

The check a contract makes, with only BLS_G1_MSM and BLS_PAIRING_CHECK:

    L = C + y * (-G1) + z * pi
    e(L, G2) * e(-pi, [tau]2) == 1

which is e(C - y G1 + z pi, G2) = e(pi, [tau]2), i.e. f(tau) - y =
(tau - z) q(tau). -G1 is a constant, so the contract needs no field
arithmetic on y.

Run with the reference model's environment:
    PYTHONPATH=tools/lotus-v2-reference tools/lotus-v2-reference/.venv/bin/python \
        tools/lotus-compiler/examples/gallery/bls12-381/kzg-generator.py
"""

import json
import random
from pathlib import Path

from py_ecc.optimized_bls12_381 import G1, G2, multiply, neg

from lotus_v2_reference import bls12_381 as bls

R = bls.R
rng = random.Random(0x4B5A47)
tau = rng.randrange(1, R)
coeffs = [rng.randrange(R) for _ in range(8)]
z = rng.randrange(R)


def evaluate(poly, x):
    acc = 0
    for c in reversed(poly):
        acc = (acc * x + c) % R
    return acc


y = evaluate(coeffs, z)
# q = (f - y) / (X - z) by synthetic division.
q = [0] * (len(coeffs) - 1)
q[-1] = coeffs[-1]
for i in range(len(coeffs) - 2, 0, -1):
    q[i - 1] = (coeffs[i] + z * q[i]) % R
assert (evaluate(coeffs, tau) - y) % R == evaluate(q, tau) * (tau - z) % R

srs = [bls.encode_g1(multiply(G1, pow(tau, i, R))) for i in range(len(coeffs))]
commitment = bls.g1_msm([(p, c.to_bytes(32, "little")) for p, c in zip(srs, coeffs)])
proof = bls.g1_msm([(p, c.to_bytes(32, "little")) for p, c in zip(srs, q)])
neg_g1 = bls.encode_g1(neg(G1))
g2 = bls.encode_g2(G2)
tau_g2 = bls.encode_g2(multiply(G2, tau))

le = lambda n: n.to_bytes(32, "little").hex()  # noqa: E731
lhs = bls.g1_msm([(commitment, (1).to_bytes(32, "little")),
                  (neg_g1, y.to_bytes(32, "little")),
                  (proof, z.to_bytes(32, "little"))])
neg_proof = bytearray(proof)
neg_proof[0] ^= 0x20
assert bls.pairing_check([(lhs, g2), (bytes(neg_proof), tau_g2)])
wrong = bls.g1_msm([(commitment, (1).to_bytes(32, "little")),
                    (neg_g1, ((y + 1) % R).to_bytes(32, "little")),
                    (proof, z.to_bytes(32, "little"))])
assert not bls.pairing_check([(wrong, g2), (bytes(neg_proof), tau_g2)])

out = {
    "description": "One KZG opening on BLS12-381 from a toy setup (tau from a fixed seed).",
    "generator": "kzg-generator.py",
    "commitment": commitment.hex(),
    "z": le(z),
    "y": le(y),
    "proof": proof.hex(),
    "g2": g2.hex(),
    "tau_g2": tau_g2.hex(),
}
out["neg_g1"] = neg_g1.hex()
Path(__file__).with_name("kzg-fixture.json").write_text(json.dumps(out, indent=2) + "\n")
print("ok")
