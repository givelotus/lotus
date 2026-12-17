"""Shared test vectors for CHECKDATAMULTISIG (0xfd) and CHECKDATAMULTISIGVERIFY
(0xfe), consensus.

The rule (docs/lotus/scripts.md, "CHECKDATAMULTISIG"):

    bitfield sig_1 .. sig_m message key_1 .. key_n N(m) N(n) N(algorithm)
        CHECKDATAMULTISIG -> Boolean
        CHECKDATAMULTISIGVERIFY ->

The algorithm is one of CHECKDATASIG's (0 BIP340, 1 P-256, 2 Ed25519,
3 secp256k1 ECDSA, 4 ML-DSA-44, 5 ML-DSA-65, 6 ML-DSA-87, and SHRINCS under
the empty context: 7 either kind, 8 stateful only, 9 stateless only) and
holds for every key. The
counts are CHECKMULTISIG's (1 <= m <= n <= 64) and so is the bitfield: bit i
selects key_(i+1), and the signatures answer the selected keys in ascending
order. A key the bitfield does not select is only checked for the profile's
key size. Each selected pair goes through CHECKDATASIG's checks: a malformed
selected key is a script error, a signature that does not verify (of any
size) is false. An unknown algorithm, bad counts, a message that is not 32
bytes, a key of the wrong size and a bitfield of the wrong width, with a bit
beyond n or with a popcount other than m are script errors in both forms.

Each row is a script (the keys and the constants, as a locking script would
hold them) with its arguments (bitfield, signatures, message), the outcome
(`true`, `false` or `error`) and the static charge on the approved schedule.
The plain form's rows end in nothing when the outcome is true, NOT when it
is false and DROP ONE when it is an error, so a wrong answer never passes;
the VERIFY form's rows end in ONE. The node's differential_data_multisig.py
runs every row through lotus_v2_vm_cost_runner --charge-approved-wide.

The expected outcome comes from `rule` below, written out from the rule
above, with each signature checked by the scheme's own verifier; every case
also states the outcome it was written to show and the generator stops if
they disagree. Each static charge is the closed form in `closed_charge`
(script bytes, two or more per push, and CHECKDATASIG's price for the
algorithm times m, or for 64 signatures when m is not a constant, or for the
dearest profile when the algorithm is not one; a SHRINCS price is the one
for the largest of the m signatures), and the generator stops if the
reference's cost pass disagrees.

Keys are made from fixed seeds: BIP340 and secp256k1 with coincurve, P-256
ECDSA and Ed25519 by the short signers below over the reference's curve
code, ML-DSA by the reference's FIPS 204 code (keygen_internal of a fixed
xi, signing with rnd = 0), SHRINCS by the pinned BIP 363 code
(vectors/_bip363_shrincs.py) with the empty context: key 0 and key 2 sign
statefully, key 1 statelessly. Run from tools/lotus-v2-reference:

    PYTHONPATH=. python3 vectors/gen_data_multisig_vectors.py
"""

from __future__ import annotations

import json
from hashlib import sha256, sha512
from pathlib import Path

from coincurve import PrivateKey

import sys

from lotus_v2_reference import vm as _vm
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.fips204 import ML_DSA
from lotus_v2_reference.resources import shrincs_charge
from lotus_v2_reference.shrincs import verify as shrincs_verify
from lotus_v2_reference.vm import VMError, decode, evaluate, number
from lotus_v2_reference.vm_cost import static_size_cost

HERE = Path(__file__).resolve().parent
OUTPUT_FILE = HERE / "data_multisig_vectors.json"
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import _bip363_shrincs as _bip363  # noqa: E402
PLAIN, VERIFY = 0xFD, 0xFE
NOT, DROP, ONE, ADD1 = 0x9C, 0x79, 0x4E, 0x98
MAX_KEYS = 64
NAMES = {0: "BIP340", 1: "P-256", 2: "Ed25519", 3: "secp256k1 ECDSA",
         4: "ML-DSA-44", 5: "ML-DSA-65", 6: "ML-DSA-87", 7: "SHRINCS",
         8: "SHRINCS stateful", 9: "SHRINCS stateless"}
KEY_BYTES = {0: 32, 1: 33, 2: 32, 3: 33, 4: 1312, 5: 1952, 6: 2592,
             7: 48, 8: 48, 9: 48}
SIG_BYTES = {0: 64, 1: 64, 2: 64, 3: 64, 4: 2420, 5: 3309, 6: 4627}
SHRINCS = (7, 8, 9)
# CHECKDATASIG's prices (docs/lotus/costs-and-fees.md): in place, then
# CHECKDATASIGVERIFY's.
PRICE = {0: 320, 1: 870, 2: 49_400, 3: 330, 4: 730, 5: 1_150, 6: 2_000}
VERIFY_PRICE = {0: 320, 1: 870, 2: 41_000, 3: 330, 4: 730, 5: 1_150, 6: 2_000}
MESSAGE = sha256(b"lotus data multisig vectors").digest()
# The runner's cap; a nonconstant algorithm is priced above the node's own
# 1,000,000 (see the "algorithm not a constant" row).
PROFILE = approved_vm_profile(max_invocation_cost=10_000_000)


# --- signers ---------------------------------------------------------------

def _ecdsa(curve, secret: int, message: bytes) -> bytes:
    """Low-S r||s over the digest `message`, k from a hash of both."""
    n = curve.n
    e = int.from_bytes(message, "big")
    counter = 0
    while True:
        k = int.from_bytes(sha256(secret.to_bytes(32, "big") + message +
                                  bytes([counter])).digest(), "big") % n
        counter += 1
        if not k:
            continue
        r = curve._mul(k, curve.g)[0] % n
        s = pow(k, -1, n) * (e + r * secret) % n
        if r and s:
            return r.to_bytes(32, "big") + min(s, n - s).to_bytes(32, "big")


def _sec1(curve, secret: int) -> bytes:
    x, y = curve._mul(secret, curve.g)
    return bytes([2 + (y & 1)]) + x.to_bytes(32, "big")


def _ed_encode(point) -> bytes:
    x, y = point
    return (y | ((x & 1) << 255)).to_bytes(32, "little")


def _ed_keys(seed: bytes):
    h = sha512(seed).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    return a, h[32:], _ed_encode(_vm._ed_mul(a, _vm._ED_B))


def _ed_sign(seed: bytes, message: bytes) -> bytes:
    a, prefix, public = _ed_keys(seed)
    r = int.from_bytes(sha512(prefix + message).digest(), "little") % _vm._ED_L
    big_r = _ed_encode(_vm._ed_mul(r, _vm._ED_B))
    k = int.from_bytes(sha512(big_r + public + message).digest(), "little") % _vm._ED_L
    return big_r + ((r + k * a) % _vm._ED_L).to_bytes(32, "little")


_MLDSA = {4: ML_DSA("ML-DSA-44"), 5: ML_DSA("ML-DSA-65"), 6: ML_DSA("ML-DSA-87")}
_MLDSA_KEYS: dict[tuple[int, int], tuple[bytes, bytes]] = {}


def _mldsa_pair(algorithm: int, index: int) -> tuple[bytes, bytes]:
    if (algorithm, index) not in _MLDSA_KEYS:
        _MLDSA_KEYS[(algorithm, index)] = _MLDSA[algorithm].keygen_internal(
            bytes([algorithm, index]) * 16)
    return _MLDSA_KEYS[(algorithm, index)]


_SHRINCS_KEYS: dict[int, tuple[bytes, bytes]] = {}
_SHRINCS_SIGS: dict[tuple[int, bytes, bytes], bytes] = {}


def _shrincs_pair(index: int) -> tuple[bytes, bytes]:
    if index not in _SHRINCS_KEYS:
        _SHRINCS_KEYS[index] = _bip363.shrincs_keygen(
            sha256(b"lotus data multisig shrincs" + bytes([index])).digest() + bytes(16),
            bytes([0, 8]))
    return _SHRINCS_KEYS[index]


def shrincs_sign(index: int, message: bytes = MESSAGE, ctx: bytes = b"") -> bytes:
    """Key 1 signs statelessly, the others statefully at leaf 3."""
    if (index, message, ctx) not in _SHRINCS_SIGS:
        signature = _bip363.shrincs_sign(message, ctx, _shrincs_pair(index)[0],
                                         None if index == 1 else 3, None)
        assert isinstance(signature, bytes), signature
        _SHRINCS_SIGS[(index, message, ctx)] = signature
    return _SHRINCS_SIGS[(index, message, ctx)]


def key(algorithm: int, index: int) -> bytes:
    if algorithm in SHRINCS:
        return _shrincs_pair(index)[1]
    secret = index + 11
    if algorithm == 0:
        return PrivateKey(secret.to_bytes(32, "big")).public_key_xonly.format()
    if algorithm == 1:
        return _sec1(_vm._P256, secret)
    if algorithm == 2:
        return _ed_keys(bytes([index]) * 32)[2]
    if algorithm == 3:
        return PrivateKey(secret.to_bytes(32, "big")).public_key.format()
    return _mldsa_pair(algorithm, index)[0]


def sign(algorithm: int, index: int, message: bytes = MESSAGE) -> bytes:
    if algorithm in SHRINCS:
        return shrincs_sign(index, message)
    secret = index + 11
    if algorithm == 0:
        return PrivateKey(secret.to_bytes(32, "big")).sign_schnorr(message, bytes(32))
    if algorithm == 1:
        return _ecdsa(_vm._P256, secret, message)
    if algorithm == 2:
        return _ed_sign(bytes([index]) * 32, message)
    if algorithm == 3:
        return _ecdsa(_vm._SECP256K1, secret, message)
    return _MLDSA[algorithm].sign(_mldsa_pair(algorithm, index)[1], message, b"", bytes(32))


# --- the rule --------------------------------------------------------------

def _key_ok(algorithm: int, public: bytes) -> bool:
    """CHECKDATASIG's key check for a key of the profile's size."""
    if algorithm == 0:
        try:
            from coincurve import PublicKeyXOnly
            PublicKeyXOnly(public)
            return True
        except ValueError:
            return False
    if algorithm == 2:
        return _vm._ed_decode(public) is not None
    if algorithm in (1, 3):
        return (_vm._P256 if algorithm == 1 else _vm._SECP256K1).lift_key(public) is not None
    return True  # every ML-DSA and SHRINCS key of the set's size is one


def _verifies(algorithm: int, public: bytes, signature: bytes, message: bytes) -> bool:
    if algorithm in SHRINCS:
        # The BIP's own verifier, with the kind the algorithm admits.
        if algorithm == 8 and signature[:1] == b"\xff" or \
                algorithm == 9 and signature[:1] != b"\xff":
            return False
        return bool(_bip363.shrincs_verify(message, signature, b"", public))
    if len(signature) != SIG_BYTES[algorithm]:
        return False
    if algorithm == 0:
        from coincurve import PublicKeyXOnly
        return bool(PublicKeyXOnly(public).verify(signature, message))
    if algorithm == 2:
        return _vm._verify_ed25519(signature, public, message)
    if algorithm in (1, 3):
        return (_vm._P256 if algorithm == 1 else _vm._SECP256K1).verify_digest(
            public, signature, message)
    return bool(_MLDSA[algorithm].verify(public, message, signature, b""))


def rule(algorithm: int, m: int, n: int, keys, signatures, field: bytes,
         message: bytes) -> bool | None:
    """The Boolean CHECKDATAMULTISIG pushes, or None for a script error."""
    if algorithm not in KEY_BYTES:
        return None
    if not 1 <= n <= MAX_KEYS or not 1 <= m <= n:
        return None
    if len(keys) != n or len(signatures) != m:
        return None
    if len(message) != 32 or any(len(k) != KEY_BYTES[algorithm] for k in keys):
        return None
    if len(field) != (n + 7) // 8:
        return None
    bits = [i for i in range(8 * len(field)) if field[i // 8] >> (i % 8) & 1]
    if any(i >= n for i in bits) or len(bits) != m:
        return None
    if any(not _key_ok(algorithm, keys[i]) for i in bits):
        return None
    return all(_verifies(algorithm, keys[i], s, message) for i, s in zip(bits, signatures))


# --- scripts and charges ---------------------------------------------------

def push(data: bytes) -> bytes:
    if 1 <= len(data) <= 75:
        return bytes([len(data)]) + data
    if len(data) < 253:
        return b"\x4c" + bytes([len(data)]) + data
    return b"\x4c\xfd" + len(data).to_bytes(2, "little") + data


def literal(value: int) -> bytes:
    if value == 0:
        return b"\x00"
    if 1 <= value <= 16:
        return bytes([0x4D + value])
    return push(value.to_bytes(16, "little", signed=True))


def bitfield(n: int, selected) -> bytes:
    out = bytearray((n + 7) // 8)
    for i in selected:
        out[i // 8] |= 1 << (i % 8)
    return bytes(out)


def _kib(size: int) -> int:
    return -(-size // 1024)


SUFFIX_CHARGE = {NOT: 3, DROP: 2, ONE: 2}  # NOT: 2 + 25 + 1 per KiB
# After an instruction whose stack effect is not known (counts that are not
# constants, or not ones it accepts) every operand bound is the 8,192-byte
# element limit: six operands and four results of 8 KiB.
WORST_SUFFIX_CHARGE = {NOT: 2 + 8 * (6 * 25 + 4 * 1), DROP: 1 + 8 * 10, ONE: 1 + 8 * 10}


def closed_charge(script: bytes, key_pushes, suffix: bytes, op: int,
                  algorithm: int | None, m: int | None, extra: int = 0,
                  signatures=()) -> int:
    """One unit per script byte; 1 + ceil(size / KiB) for each push or
    constant (a constant is 16 bytes); CHECKDATASIG's price for the
    algorithm (the dearest when it is not a constant) times m (64 when m is
    not a constant); 3 for a trailing NOT, 2 for DROP or ONE; `extra` for
    any other instruction."""
    table = VERIFY_PRICE if op == VERIFY else PRICE
    if algorithm in SHRINCS:
        # The price for the largest signature, the same in both forms.
        price = shrincs_charge(algorithm, max(map(len, signatures)) if m is not None
                               else 8192)
    else:
        price = table.get(algorithm, max(table.values())) if algorithm is not None \
            else max(table.values())
    count = m if m is not None else MAX_KEYS
    pushes = sum(1 + _kib(len(k)) for k in key_pushes)
    after = SUFFIX_CHARGE if m is not None else WORST_SUFFIX_CHARGE
    return (len(script) + pushes + 3 * 2 + price * count +
            sum(after[o] for o in suffix) + extra)


ROWS: list[dict] = []


def case(name: str, algorithm: int, m: int, keys, signatures, field: bytes, *,
         expect: str, message: bytes = MESSAGE, counts=None, script_algorithm=None,
         tail: bytes | None = None, extra: int = 0, priced_m: int | None = -1,
         priced_algorithm: int | None = -1, forms=(PLAIN, VERIFY)) -> None:
    """One row per form. `counts` overrides the (m, n) the script pushes and
    `script_algorithm` the algorithm; `tail` replaces the three constants
    (for nonconstant ones), with `extra` its charge."""
    n_pushed, m_pushed = (len(keys), m) if counts is None else (counts[1], counts[0])
    a_pushed = algorithm if script_algorithm is None else script_algorithm
    outcome = rule(a_pushed, m_pushed, n_pushed, keys, signatures, field, message)
    got = "error" if outcome is None else ("true" if outcome else "false")
    assert got == expect, (name, got, expect)
    constants = tail if tail is not None else (literal(m_pushed) + literal(n_pushed) +
                                               literal(a_pushed))
    for op in forms:
        if op == PLAIN:
            suffix = {"true": b"", "false": bytes([NOT]), "error": bytes([DROP, ONE])}[expect]
        else:
            suffix = bytes([ONE])
        script = b"".join(push(k) for k in keys) + constants + bytes([op]) + suffix
        args = [field, *signatures, message]
        charge = static_size_cost(decode(script, PROFILE), PROFILE,
                                  initial_sizes=tuple(len(a) for a in args),
                                  script_length=len(script), input_count=1,
                                  output_count=1)
        static = len(script) * PROFILE.structural_byte_cost + charge.cost
        pm = m_pushed if priced_m == -1 else priced_m
        pa = a_pushed if priced_algorithm == -1 else priced_algorithm
        if tail is None:
            want = closed_charge(script, keys, suffix, op, pa, pm, signatures=signatures)
            assert static == want, (name, static, want)
        else:
            want = closed_charge(script, keys, suffix, op, pa, pm, extra, signatures)
            assert static == want, (name, static, want)
        succeeds = expect == "true" if op == PLAIN else expect == "true"
        if op == PLAIN and expect == "false":
            succeeds = True
        try:
            result = evaluate(script, tuple(args), PROFILE)
            ok = result.success and not result.automatic
        except VMError:
            ok = False
        assert ok == succeeds, (name, op, ok)
        if ok:
            assert result.charged_cost == static, name
            assert tuple(result.stack) == (number(1),), name
        ROWS.append({
            "name": f"{name} ({'CHECKDATAMULTISIG' if op == PLAIN else 'CHECKDATAMULTISIGVERIFY'})",
            "opcode": f"{op:02x}", "algorithm": a_pushed, "script_hex": script.hex(),
            "args_hex": [a.hex() for a in args],
            "outcome": expect if op == PLAIN else ("true" if expect == "true" else "error"),
            "succeeds": succeeds, "static_cost": static})


def wrong_scheme(algorithm: int) -> tuple[int, int]:
    """Another scheme whose signature has this one's size: BIP340 for the
    64-byte schemes (P-256 for BIP340), the other ML-DSA set's... which has
    another size, so ML-DSA-44 takes an ML-DSA-65 signature cut to 2,420
    bytes, ML-DSA-65 an ML-DSA-44 signature padded to 3,309 and ML-DSA-87
    an ML-DSA-65 signature padded to 4,627."""
    return {0: (1, 0), 1: (0, 0), 2: (0, 0), 3: (0, 0), 4: (5, 0), 5: (4, 0),
            6: (5, 0)}[algorithm]


def build() -> dict:
    for a in range(7):
        label = NAMES[a]
        keys = [key(a, i) for i in range(3)]
        sigs = [sign(a, i) for i in range(3)]
        case(f"{label} 2-of-3, keys 1 and 3", a, 2, keys, [sigs[0], sigs[2]],
             bitfield(3, (0, 2)), expect="true")
        case(f"{label} 1-of-1", a, 1, keys[:1], sigs[:1], bitfield(1, (0,)), expect="true")
        case(f"{label} 3-of-3", a, 3, keys, sigs, bitfield(3, (0, 1, 2)), expect="true")
        other, index = wrong_scheme(a)
        foreign = sign(other, index)
        foreign = (foreign + bytes(SIG_BYTES[a]))[:SIG_BYTES[a]]
        case(f"{label} 2-of-3, second signature of another scheme", a, 2, keys,
             [sigs[0], foreign], bitfield(3, (0, 1)), expect="false")
        case(f"{label} 2-of-3, signatures swapped", a, 2, keys, [sigs[2], sigs[0]],
             bitfield(3, (0, 2)), expect="false")
        case(f"{label} 2-of-3, empty signature", a, 2, keys, [sigs[0], b""],
             bitfield(3, (0, 1)), expect="false")
        case(f"{label} 2-of-2, duplicate key", a, 2, [keys[0], keys[0]],
             [sigs[0], sigs[0]], bitfield(2, (0, 1)), expect="true")
        malformed = {0: bytes.fromhex(
            "eefdea4cdb677750a420fee807eacf21eb9898ae79b9768766e4faa04a2d4a34"),
            1: bytes([2]) + (1).to_bytes(32, "big"),
            2: (2**255 - 19 + 1).to_bytes(32, "little"),  # y >= p
            3: bytes([4]) + bytes(32),
            4: bytes(1312), 5: bytes(1952), 6: bytes(2592)}[a]
        case(f"{label} 2-of-3, unselected key malformed", a, 2,
             [keys[0], malformed, keys[2]], [sigs[0], sigs[2]], bitfield(3, (0, 2)),
             expect="true")
        case(f"{label} 2-of-3, unselected key of the wrong size", a, 2,
             [keys[0], keys[1][:-1], keys[2]], [sigs[0], sigs[2]], bitfield(3, (0, 2)),
             expect="error")
        if a < 4:  # every ML-DSA key of the right size is well formed
            case(f"{label} 2-of-3, selected key malformed", a, 2,
                 [keys[0], malformed, keys[2]], [sigs[0], sigs[1]], bitfield(3, (0, 1)),
                 expect="error")
            case(f"{label} 2-of-3, selected key malformed after a failure", a, 2,
                 [keys[0], malformed, keys[2]], [b"", sigs[1]], bitfield(3, (0, 1)),
                 expect="error")
    # SHRINCS: keys 0 and 2 sign statefully, key 1 statelessly.
    keys = [key(7, i) for i in range(3)]
    sigs = [sign(7, i) for i in range(3)]
    for a in SHRINCS:
        label = NAMES[a]
        stateful_ok = "false" if a == 9 else "true"
        stateless_ok = "false" if a == 8 else "true"
        case(f"{label} 1-of-1, stateful", a, 1, keys[:1], sigs[:1], bitfield(1, (0,)),
             expect=stateful_ok)
        case(f"{label} 1-of-1, stateless", a, 1, keys[1:2], sigs[1:2], bitfield(1, (0,)),
             expect=stateless_ok)
        case(f"{label} 2-of-3, keys 1 and 3, stateful", a, 2, keys, [sigs[0], sigs[2]],
             bitfield(3, (0, 2)), expect=stateful_ok)
        case(f"{label} 2-of-3, keys 1 and 2, stateful and stateless", a, 2, keys,
             [sigs[0], sigs[1]], bitfield(3, (0, 1)),
             expect="true" if a == 7 else "false")
    case("SHRINCS 3-of-3", 7, 3, keys, sigs, bitfield(3, (0, 1, 2)), expect="true")
    case("SHRINCS 2-of-3, signatures swapped", 7, 2, keys, [sigs[2], sigs[0]],
         bitfield(3, (0, 2)), expect="false")
    case("SHRINCS 2-of-3, empty signature", 7, 2, keys, [sigs[0], b""],
         bitfield(3, (0, 1)), expect="false")
    case("SHRINCS 2-of-3, signed under a nonempty context", 7, 2, keys,
         [sigs[0], shrincs_sign(2, MESSAGE, b"lotus")], bitfield(3, (0, 2)),
         expect="false")
    case("SHRINCS 2-of-3, another message", 7, 2, keys, [sigs[0], sigs[2]],
         bitfield(3, (0, 2)), message=bytes(32), expect="false")
    case("SHRINCS 2-of-3, selected key of the wrong size", 7, 2,
         [keys[0], keys[1][:-1], keys[2]], [sigs[0], sigs[2]], bitfield(3, (0, 2)),
         expect="error")
    case("SHRINCS 2-of-3, unselected key of another key's bytes", 7, 2,
         [keys[0], bytes(48), keys[2]], [sigs[0], sigs[2]], bitfield(3, (0, 2)),
         expect="true")
    case("SHRINCS keys under algorithm 6", 7, 2, keys, [sigs[0], sigs[2]],
         bitfield(3, (0, 2)), script_algorithm=6, expect="error")
    for a in SHRINCS:
        assert all(shrincs_verify(MESSAGE, s, b"", k, 0) for k, s in zip(keys, sigs))
    keys = [key(1, i) for i in range(3)]
    sigs = [sign(1, i) for i in range(3)]
    p256 = dict(keys=keys, field=bitfield(3, (0, 2)))
    case("m = 0", 1, 0, keys, [], bitfield(3, ()), expect="error", priced_m=None)
    case("m > n", 1, 4, keys, [sigs[0], sigs[1], sigs[2], sigs[0]],
         bitfield(3, (0, 1, 2)), expect="error", priced_m=None)
    case("n = 65", 0, 1, [key(0, 0)] * 65, [sign(0, 0)], bitfield(65, (0,)),
         expect="error", priced_m=None, forms=(PLAIN,))
    case("bitfield one byte too wide", 1, 2, keys, [sigs[0], sigs[2]],
         bitfield(3, (0, 2)) + b"\x00", expect="error")
    case("bitfield empty", 1, 2, keys, [sigs[0], sigs[2]], b"", expect="error")
    case("bit beyond n", 1, 2, keys, [sigs[0], sigs[2]], bitfield(4, (0, 3)),
         expect="error")
    case("popcount below m", 1, 2, keys, [sigs[0], sigs[2]], bitfield(3, (0,)),
         expect="error")
    case("popcount above m", 1, 2, keys, [sigs[0], sigs[2]], bitfield(3, (0, 1, 2)),
         expect="error")
    case("message of 31 bytes", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         message=MESSAGE[:31], expect="error")
    case("message of 33 bytes", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         message=MESSAGE + b"\x00", expect="error")
    case("another message", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         message=bytes(32), expect="false")
    case("algorithm 10", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         script_algorithm=10, expect="error", priced_algorithm=None)
    case("P-256 keys under algorithm 7", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         script_algorithm=7, expect="error")
    case("algorithm -1", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         script_algorithm=-1, expect="error", priced_algorithm=None)
    case("P-256 keys under algorithm 3", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         script_algorithm=3, expect="error")
    # Constants that are not: m computed (2 = 1 ADD1) prices 64 signatures of
    # the algorithm; a computed algorithm the dearest profile, for 64, which
    # is over the node's 1,000,000 cap.
    case("m not a constant", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         tail=literal(1) + bytes([ADD1]) + literal(3) + literal(1), extra=3,
         expect="true", priced_m=None)
    case("algorithm not a constant", 1, 2, keys, [sigs[0], sigs[2]], p256["field"],
         tail=literal(2) + literal(3) + literal(0) + bytes([ADD1]), extra=3,
         expect="true", priced_m=None, priced_algorithm=None)
    return {"schema": "lotus/data-multisig-vectors/1",
            "opcodes": {"CHECKDATAMULTISIG": "fd", "CHECKDATAMULTISIGVERIFY": "fe"},
            "rows": ROWS}


if __name__ == "__main__":
    OUTPUT_FILE.write_text(json.dumps(build(), indent=1) + "\n", encoding="utf-8")
    print(f"wrote {OUTPUT_FILE} ({len(ROWS)} rows)")
