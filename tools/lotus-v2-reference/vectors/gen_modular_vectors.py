"""Shared test vectors for MULMOD (0xb5), MODEXP (0xb6) and MODINV (0x87).

Each row pushes its operands, runs the opcode and compares the result with
the expected residue (EQUAL), with the static charge the approved schedule
gives it. Expected values come from Python's ``%`` and ``pow``, which give the
residue in [0, m) whatever the operands' signs. Widths run from 16 to 1,024
bytes; MODEXP has rows with a constant exponent (priced at its bit length)
and with a computed one (priced at every bit its size allows). Error rows
cover m <= 0, a negative exponent and a missing inverse. The node's
lotus_v2_vm_cost_runner --charge-approved reproduces each static charge.

Writes modular_vectors.json next to this file. Run from
tools/lotus-v2-reference:

    PYTHONPATH=. python3 vectors/gen_modular_vectors.py
"""

from __future__ import annotations

import json
import random
from pathlib import Path

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import VMError, decode, evaluate, number
from lotus_v2_reference.vm_cost import static_size_cost

OUTPUT_FILE = Path(__file__).resolve().parent / "modular_vectors.json"
MULMOD, MODEXP, MODINV, EQUAL, ADD1 = 0xB5, 0xB6, 0x87, 0x91, 0x98
SECP256K1_P = 2**256 - 2**32 - 977
BLS12_381_P = int("1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f624"
                  "1eabfffeb153ffffb9feffffffffaaab", 16)


def enc(v: int, width: int) -> bytes:
    return v.to_bytes(width, "little", signed=True)


def width(v: int) -> int:
    w = 16
    while not -(1 << (8 * w - 1)) <= v < (1 << (8 * w - 1)):
        w += 1
    return w


def push(data: bytes) -> bytes:
    n = len(data)
    if n <= 75:
        return bytes([n]) + data
    if n < 253:
        return b"\x4c" + bytes([n]) + data
    return b"\x4c\xfd" + n.to_bytes(2, "little") + data


def row(name, op, script_ops: bytes, args, expected):
    profile = approved_vm_profile()
    script = script_ops + bytes([op])
    if expected is not None:
        script += push(expected) + bytes([EQUAL])
    else:
        script += b"\x79\x4e"  # DROP ONE: success would mean the error was missed
    charge = static_size_cost(decode(script, profile), profile,
                              initial_sizes=tuple(len(a) for a in args),
                              script_length=len(script), input_count=1,
                              output_count=1)
    static_cost = len(script) * profile.structural_byte_cost + charge.cost
    if expected is None:
        try:
            result = evaluate(script, tuple(args), profile)
        except VMError:
            result = None
        assert result is None or not result.success, name
    else:
        result = evaluate(script, tuple(args), profile)
        assert result.success and not result.automatic, name
        assert tuple(result.stack) == (number(1),), name
        assert result.charged_cost == static_cost, name
    return {"name": name, "opcode": f"{op:02x}", "script_hex": script.hex(),
            "args_hex": [a.hex() for a in args],
            "result_hex": None if expected is None else expected.hex(),
            "static_cost": static_cost}


def build() -> dict:
    rng = random.Random(0x40D)
    rows = []
    moduli = [("m=1", 1, 16), ("m=7", 7, 16), ("even 2^64", 1 << 64, 16),
              ("secp256k1 p", SECP256K1_P, 33), ("BLS12-381 p", BLS12_381_P, 48)]
    for w in (64, 128, 256, 512, 1024):
        moduli.append((f"random odd {w} bytes",
                       rng.randrange(1 << (8 * w - 2), 1 << (8 * w - 1)) | 1, w))
    for label, m, wm in moduli:
        span = m * 3 if wm < 1024 else m  # operands stay within 1,024 bytes
        a = rng.randrange(-span, span)
        b = rng.randrange(-span, span)
        wa, wb = max(width(a), 16), max(width(b), 16)
        rows.append(row(f"mulmod {label}", MULMOD, b"",
                        [enc(a, wa), enc(b, wb), enc(m, wm)], enc(a * b % m, wm)))
        e = rng.randrange(0, 1 << min(8 * wm - 1, 256))
        rows.append(row(f"modexp {label}", MODEXP, b"",
                        [enc(a, wa), enc(m, wm), enc(e, 16 if e < 1 << 127 else 33)],
                        enc(pow(a, e, m), wm)))
        # A constant exponent priced at its bit length.
        rows.append(row(f"modexp {label} literal 65537", MODEXP, push(enc(65537, 16)),
                        [enc(a, wa), enc(m, wm)], enc(pow(a, 65537, m), wm)))
        inv = 1 if m == 1 else (a if m == 1 << 64 and a % 2 else a | 1)
        try:
            expected = pow(inv, -1, m)
            rows.append(row(f"modinv {label}", MODINV, b"",
                            [enc(inv, max(width(inv), 16)), enc(m, wm)],
                            enc(expected, wm)))
        except ValueError:
            pass
    rows.append(row("modexp 0^0 mod 7", MODEXP, b"",
                    [enc(0, 16), enc(7, 16), enc(0, 16)], enc(1, 16)))
    rows.append(row("modexp 0^0 mod 1", MODEXP, b"",
                    [enc(0, 16), enc(1, 16), enc(0, 16)], enc(0, 16)))
    rows.append(row("modexp computed exponent", MODEXP,
                    push(enc(65536, 16)) + bytes([ADD1]),
                    [enc(3, 16), enc(SECP256K1_P, 33)], enc(pow(3, 65537, SECP256K1_P), 33)))
    errors = [
        row("mulmod m=0", MULMOD, b"", [enc(3, 16), enc(5, 16), enc(0, 16)], None),
        row("mulmod m<0", MULMOD, b"", [enc(3, 16), enc(5, 16), enc(-7, 16)], None),
        row("modexp negative exponent", MODEXP, b"",
            [enc(2, 16), enc(7, 16), enc(-1, 16)], None),
        row("modexp m=0", MODEXP, b"", [enc(2, 16), enc(0, 16), enc(3, 16)], None),
        row("modinv no inverse", MODINV, b"", [enc(6, 16), enc(9, 16)], None),
        row("modinv zero", MODINV, b"", [enc(0, 16), enc(7, 16)], None),
        row("modinv m<0", MODINV, b"", [enc(3, 16), enc(-11, 16)], None),
    ]
    return {"schema": "lotus/modular-vectors/1",
            "opcodes": {"MULMOD": "b5", "MODEXP": "b6", "MODINV": "87"},
            "valid": rows, "errors": errors}


if __name__ == "__main__":
    OUTPUT_FILE.write_text(json.dumps(build(), indent=1) + "\n", encoding="utf-8")
    print(f"wrote {OUTPUT_FILE}")
