"""Shared script vectors for BLS_G1_MSM (0xf7) and BLS_PAIRING_CHECK (0xf8).

Each valid row is a script that leaves one true value, with its arguments and
the static charge the approved schedule gives it (which the reference model
also meters). The rows include the Groth16 verifier and the KZG opening check
of tools/lotus-compiler/examples/gallery/bls12-381, a point negated by XOR
with one byte 0x20, and counts that are not constants (charged for the most
terms or pairs). Error rows are scripts that fail. The node, the reference
and the compiler's VM check every row.

The point and pairing rules themselves are covered by bls12_381_vectors.json
(gen_bls12_381_vectors.py), which these rows do not repeat.

Writes bls_opcode_vectors.json next to this file. Run from
tools/lotus-v2-reference:

    PYTHONPATH=. python3 vectors/gen_bls_opcode_vectors.py
"""

from __future__ import annotations

import json
from pathlib import Path

from lotus_v2_reference import bls12_381 as bls
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import VMError, decode, evaluate, number
from lotus_v2_reference.vm_cost import static_size_cost

HERE = Path(__file__).resolve().parent
OUTPUT_FILE = HERE / "bls_opcode_vectors.json"
GALLERY = HERE.parents[1] / "lotus-compiler" / "examples" / "gallery" / "bls12-381"

MSM, PAIRING = 0xF7, 0xF8
EQUAL, VERIFY, NOT, NOP, DROP = 0x91, 0x69, 0x9C, 0x60, 0x79
XOR, DUP, PICK, ROLL, ROT, SWAP = 0x90, 0x7A, 0x7D, 0x7E, 0x7F, 0x80
TOALT, FROMALT = 0x70, 0x71

G1 = bytes.fromhex("97f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac58"
                   "6c55e83ff97a1aeffb3af00adb22c6bb")
G2 = bytes.fromhex("93e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049"
                   "334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051"
                   "c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb8")


def push(data: bytes) -> bytes:
    n = len(data)
    if n == 0:
        return b"\x4c\x00"
    if n <= 75:
        return bytes([n]) + data
    if n < 253:
        return b"\x4c" + bytes([n]) + data
    return b"\x4c\xfd" + n.to_bytes(2, "little") + data


def small(k: int) -> bytes:
    """The one-byte push of 1..16 (ONE is 0x4e)."""
    assert 1 <= k <= 16
    return bytes([0x4D + k])


def scalar(v: int) -> bytes:
    return v.to_bytes(32, "little")


def negate(point: bytes) -> bytes:
    return bytes([point[0] ^ 0x20]) + point[1:]


def row(name: str, script: bytes, args: tuple[bytes, ...] = ()) -> dict:
    profile = approved_vm_profile()
    charge = static_size_cost(decode(script, profile), profile,
                              initial_sizes=tuple(len(a) for a in args),
                              script_length=len(script), input_count=1,
                              output_count=1)
    static_cost = len(script) * profile.structural_byte_cost + charge.cost
    result = evaluate(script, args, profile)
    assert result.success and not result.automatic, name
    assert tuple(result.stack) == (number(1),), name
    assert result.charged_cost == static_cost, name
    return {"name": name, "script_hex": script.hex(),
            "args_hex": [a.hex() for a in args], "static_cost": static_cost}


def error(name: str, script: bytes, args: tuple[bytes, ...] = ()) -> dict:
    try:
        evaluate(script, args, approved_vm_profile())
    except VMError:
        return {"name": name, "script_hex": script.hex(),
                "args_hex": [a.hex() for a in args]}
    raise AssertionError(f"{name} did not fail")


def groth16_script(vk: dict, literal_counts: bool = True) -> bytes:
    """Arguments -A, B, C, y (y on top). Checks
    e(-A, B) e(alpha, beta) e(IC0 + y IC1, gamma) e(C, delta) == 1."""
    gap = bytes([NOP]) if not literal_counts else b""
    return b"".join([
        push(bytes.fromhex(vk["ic"][0])), push(scalar(1)), push(bytes.fromhex(vk["ic"][1])),
        small(3), bytes([ROLL]),                # -A B C IC0 1 IC1 y
        small(2), gap, bytes([MSM]),            # -A B C L
        bytes([SWAP, TOALT]),                   # -A B L         alt: C
        push(bytes.fromhex(vk["alpha_g1"])), push(bytes.fromhex(vk["beta_g2"])),
        bytes([ROT]),                           # -A B alpha beta L
        push(bytes.fromhex(vk["gamma_g2"])), bytes([FROMALT]),
        push(bytes.fromhex(vk["delta_g2"])),
        small(4), gap, bytes([PAIRING]),
    ])


def kzg_script(f: dict) -> bytes:
    """Argument pi (the opening proof). Checks that the polynomial committed
    to by C takes the value y at z: with L = C - y G1 + z pi,
    e(L, G2) e(-pi, [tau]G2) == 1."""
    return b"".join([
        push(bytes.fromhex(f["commitment"])), push(scalar(1)),
        push(bytes.fromhex(f["neg_g1"])), push(bytes.fromhex(f["y"])),
        small(4), bytes([PICK]),                # pi C 1 -G1 y pi
        push(bytes.fromhex(f["z"])), small(3), bytes([MSM]),  # pi L
        push(bytes.fromhex(f["g2"])), bytes([ROT]),          # L G2 pi
        push(b"\x20"), bytes([XOR]),                          # L G2 -pi
        push(bytes.fromhex(f["tau_g2"])), small(2), bytes([PAIRING]),
    ])


def build() -> dict:
    groth = json.loads((GALLERY / "groth16-fixture.json").read_text(encoding="utf-8"))
    kzg = json.loads((GALLERY / "kzg-fixture.json").read_text(encoding="utf-8"))
    vk, proof = groth["vk"], groth["proof"]
    y = scalar(int(groth["public_inputs"][0]))
    groth_args = (negate(bytes.fromhex(proof["a"])), bytes.fromhex(proof["b"]),
                  bytes.fromhex(proof["c"]), y)
    wrong_y = scalar(int(groth["public_inputs"][0]) + 1)
    pi = bytes.fromhex(kzg["proof"])
    g1_neg = negate(G1)
    five_g = bls.g1_msm([(G1, scalar(5))])

    rows = [
        row("msm 2G + 3G == 5G",
            push(G1) + push(scalar(2)) + push(G1) + push(scalar(3)) + small(2) +
            bytes([MSM]) + push(five_g) + bytes([EQUAL])),
        row("msm G + (-G) is the point at infinity",
            push(G1) + push(scalar(1)) + push(g1_neg) + push(scalar(1)) + small(2) +
            bytes([MSM]) + push(bls.INFINITY_G1) + bytes([EQUAL])),
        row("msm of infinity and a zero scalar is infinity",
            push(bls.INFINITY_G1) + push(scalar(7)) + push(G1) + push(scalar(0)) +
            small(2) + bytes([MSM]) + push(bls.INFINITY_G1) + bytes([EQUAL])),
        row("msm count not a constant (charged for 64 terms)",
            push(G1) + push(scalar(5)) + small(1) + bytes([NOP, MSM]) + push(five_g) +
            bytes([EQUAL])),
        row("xor with 20 negates a point",
            push(G1) + push(b"\x20") + bytes([XOR]) + push(g1_neg) + bytes([EQUAL])),
        row("pairing e(G, G2) e(-G, G2) == 1",
            push(G1) + push(G2) + push(g1_neg) + push(G2) + small(2) + bytes([PAIRING])),
        row("pairing e(G, G2) != 1",
            push(G1) + push(G2) + small(1) + bytes([PAIRING, NOT])),
        row("pairing with infinity in each place is one",
            push(bls.INFINITY_G1) + push(G2) + push(G1) + push(bls.INFINITY_G2) +
            small(2) + bytes([PAIRING])),
        row("groth16 proof verifies", groth16_script(vk), groth_args),
        row("groth16 proof fails for another public input",
            groth16_script(vk) + bytes([NOT]), groth_args[:3] + (wrong_y,)),
        row("groth16 proof, counts not constants",
            groth16_script(vk, literal_counts=False), groth_args),
        row("kzg opening verifies", kzg_script(kzg), (pi,)),
        row("kzg opening fails for another proof",
            kzg_script(kzg) + bytes([NOT]), (negate(pi),)),
    ]
    bad_point = negate(G1)[:47] + bytes([G1[47] ^ 1])  # off the curve, or not in G1
    errors = [
        error("msm count 0", push(G1) + push(scalar(1)) + b"\x00" + bytes([MSM])),
        error("msm count 65", push(G1) + push(scalar(1)) + push(number(65)) + bytes([MSM])),
        error("msm too few items", push(scalar(1)) + small(1) + bytes([MSM])),
        error("msm scalar equal to r", push(G1) + push(scalar(bls.R)) + small(1) + bytes([MSM])),
        error("msm scalar of 31 bytes", push(G1) + push(bytes(31)) + small(1) + bytes([MSM])),
        error("msm point uncompressed flag", push(bytes([G1[0] & 0x7F]) + G1[1:]) +
              push(scalar(1)) + small(1) + bytes([MSM])),
        error("msm G2 point in a G1 slot", push(G2) + push(scalar(1)) + small(1) + bytes([MSM])),
        error("msm infinity with the sign flag", push(bytes([0xE0]) + bytes(47)) +
              push(scalar(1)) + small(1) + bytes([MSM])),
        error("msm invalid point", push(bad_point) + push(scalar(1)) + small(1) + bytes([MSM])),
        error("pairing count 17", push(G1) + push(G2) + push(number(17)) + bytes([PAIRING])),
        error("pairing points swapped", push(G2) + push(G1) + small(1) + bytes([PAIRING])),
        error("pairing too few items", push(G1) + push(G2) + push(G1) + small(2) + bytes([PAIRING])),
    ]
    return {"schema": "lotus/bls-opcode-vectors/1",
            "opcodes": {"BLS_G1_MSM": "f7", "BLS_PAIRING_CHECK": "f8"},
            "valid": rows, "errors": errors}


if __name__ == "__main__":
    OUTPUT_FILE.write_text(json.dumps(build(), indent=1) + "\n", encoding="utf-8")
    print(f"wrote {OUTPUT_FILE}")
