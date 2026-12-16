"""Bounded P03 VM reference slice; assigned unsupported operations fail closed.

The opcode allocation is docs/lotus/tools/opcodes.json: 234 assigned bytes.
EMITLOG (0x6c) is rejected by the scan on-chain, and the EXT2 prefix (0xff) has
no assigned two-byte opcodes yet, so each is still OP_SUCCESS_EXT_N.
ENFORCEOUTPUT (0xeb) leaves its claim and state authorization in
VMResult.records for the caller's C12a deferred checks (deferred.py). No
production limits or cost coefficients are selected here.
"""

import math
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256, sha512
from types import MappingProxyType
from typing import Callable, Mapping

from .keccak import keccak256
from .encoding import MAX_INPUTS, MAX_OUTPUTS, DecodeError, Reader, encode_compact_size, encode_output
from .fips204 import ML_DSA
from .vm_context import InvocationContext, requires_branch


class VMError(ValueError):
    """This invocation fails under the implemented P03 subset."""


class UnsupportedFeature(VMError):
    """An assigned opcode needs implementation; never interpret as success."""


INT_MIN = -(1 << 127)
INT_MAX = (1 << 127) - 1
U128_MAX = (1 << 128) - 1
ASSIGNED = frozenset().union(*(range(a, b + 1) for a, b in (
    (0x00, 0x5d), (0x60, 0x66), (0x69, 0x6d), (0x70, 0x81), (0x83, 0x83), (0x85, 0x86), (0x88, 0x97),
    (0x98, 0xb6), (0xb7, 0xc7), (0xc8, 0xdf), (0xe0, 0xef), (0xf0, 0xff))))
EMITLOG = 0x6c
EXT2 = 0xff


@dataclass(frozen=True)
class VMProfile:
    max_script_bytes: int
    max_arguments: int
    max_element_bytes: int
    max_stack_items: int
    max_altstack_items: int
    max_vm_bytes: int
    max_ast_depth: int
    max_invocation_cost: int
    structural_byte_cost: int
    opcode_costs: Mapping[int, int | Callable[[tuple[int, ...], tuple[int, ...]], int]]
    # ENFORCEOUTPUT only: a flat charge per transaction output, whatever the
    # template matches. It pays for the scan and the claim's feasibility edges.
    per_tx_output_cost: int = 0
    # Opt in to the approved CHECKDATASIG and Merkle selector prices.
    approved_dynamic_pricing: bool = False

    def __post_init__(self) -> None:
        for name in ("max_script_bytes", "max_arguments", "max_element_bytes",
                     "max_stack_items", "max_altstack_items", "max_vm_bytes",
                     "max_ast_depth", "max_invocation_cost", "structural_byte_cost"):
            value = getattr(self, name)
            if type(value) is not int or value <= 0:
                raise ValueError(f"{name} must be a positive integer")
        if type(self.per_tx_output_cost) is not int or self.per_tx_output_cost < 0:
            raise ValueError("per_tx_output_cost must be a nonnegative integer")
        if type(self.approved_dynamic_pricing) is not bool:
            raise ValueError("approved_dynamic_pricing must be Boolean")
        if self.max_invocation_cost > U128_MAX:
            raise ValueError("cost cap exceeds u128")
        if any(type(k) is not int or k not in ASSIGNED or not (
            (type(v) is int and v > 0) or callable(v))
               for k, v in self.opcode_costs.items()):
            raise ValueError("opcode costs must be positive integers or cost functions for assigned bytes")
        object.__setattr__(self, "opcode_costs", MappingProxyType(dict(self.opcode_costs)))


@dataclass(frozen=True)
class Instruction:
    opcode: int
    data: bytes | None = None


@dataclass(frozen=True)
class Conditional:
    opcode: int
    then_arm: tuple["Node", ...]
    else_arm: tuple["Node", ...]
    has_else: bool


@dataclass(frozen=True)
class Loop:
    opcode: int
    body: tuple["Node", ...]


Node = Instruction | Conditional | Loop


@dataclass(frozen=True)
class VMResult:
    success: bool
    automatic: bool
    charged_cost: int
    stack: tuple[bytes, ...] | None
    # C12a records (OutputClaim, StateAuthorization) in staging order, for the
    # caller's transaction-wide deferred checks. Empty on automatic success.
    records: tuple = ()


def branch_leaf_hash(script: bytes) -> bytes:
    """P02 Leaf(script), for explicit invocation-selector cross-checks."""
    if not isinstance(script, bytes):
        raise TypeError("script must be bytes")
    try:
        from blake3 import blake3
    except ImportError as exc:
        raise UnsupportedFeature("blake3 dependency is required for branch leaves") from exc
    preimage = b"Lotus/branch\x00\x00" + encode_compact_size(len(script)) + script
    return blake3(preimage).digest()


SMT_NODE_TAG = "Lotus/smt-node"
SMT_KEY_TAG = "Lotus/smt-key"
SMT_LEAF_TAG = "Lotus/smt-leaf"


def smt_node_hash(level: int, left: bytes, right: bytes) -> bytes:
    """TaggedHash('Lotus/smt-node', 0x01 || u8(level) || left || right)."""
    if type(level) is not int or not 0 <= level <= 255:
        raise ValueError("SMT level must be 0..255")
    if not isinstance(left, bytes) or not isinstance(right, bytes) or len(left) != 32 or len(right) != 32:
        raise ValueError("SMT node children must be 32 bytes")
    from .signing import _tagged
    return _tagged(SMT_NODE_TAG, bytes((1, level)) + left + right)


def smt_key_hash(payload: bytes) -> bytes:
    """TaggedHash('Lotus/smt-key', payload)."""
    if not isinstance(payload, bytes):
        raise TypeError("payload must be bytes")
    from .signing import _tagged
    return _tagged(SMT_KEY_TAG, payload)


def smt_leaf_hash(payload: bytes) -> bytes:
    """TaggedHash('Lotus/smt-leaf', payload)."""
    if not isinstance(payload, bytes):
        raise TypeError("payload must be bytes")
    from .signing import _tagged
    return _tagged(SMT_LEAF_TAG, payload)


@lru_cache(maxsize=1)
def empty_smt_nodes() -> tuple[bytes, ...]:
    """Precomputed 256-entry EMPTY_SMT_NODE[0..255] table."""
    nodes = [b"\x00" * 32]
    for level in range(255):
        nodes.append(smt_node_hash(level, nodes[-1], nodes[-1]))
    return tuple(nodes)


@dataclass(frozen=True)
class SigningContext:
    """Externally prepared P01 messages for one selected script invocation.

    A transaction validator must independently construct and authenticate
    these messages and the branch membership proof. This object only checks
    that the claimed selected leaf matches the script passed to the VM.
    """

    selected_leaf_hash: bytes
    messages: Mapping[int, bytes]
    invocation_kind: str
    input_index: int
    output_count: int

    def __post_init__(self) -> None:
        if not isinstance(self.selected_leaf_hash, bytes) or len(self.selected_leaf_hash) != 32:
            raise ValueError("selected leaf hash must be h32")
        if self.invocation_kind not in ("spend", "mint"):
            raise ValueError("invocation kind must be spend or mint")
        if type(self.input_index) is not int or not 0 <= self.input_index < MAX_INPUTS:
            raise ValueError("input index out of range")
        if type(self.output_count) is not int or not 0 <= self.output_count <= MAX_OUTPUTS:
            raise ValueError("output count out of range")
        if any(type(mode) is not int or mode not in (0, 1, 2) or
               not isinstance(message, bytes) or len(message) != 32
               for mode, message in self.messages.items()):
            raise ValueError("messages must map defined modes to 32-byte digests")
        object.__setattr__(self, "messages", MappingProxyType(dict(self.messages)))


def _verify_checksig(signature: bytes, public_key: bytes,
                     context: SigningContext | None) -> bool:
    """CHECKSIG's check of one pair (owner decision 2026-12-15).

    A key that is not a 32-byte x-only point is a script error. A signature
    that does not verify is false, whatever its size: one that is not 64
    bytes, or 65 with mode 01 or 02, a mode the invocation cannot use, and a
    64-byte signature that fails all give false.
    """
    if context is None:
        raise UnsupportedFeature("CHECKSIG requires an authenticated signing context")
    if len(public_key) != 32:
        raise VMError("CHECKSIG key encoding")
    try:
        from coincurve import PublicKeyXOnly
    except ImportError as exc:
        raise UnsupportedFeature("coincurve 21 dependency is required for CHECKSIG") from exc
    try:
        key = PublicKeyXOnly(public_key)
    except ValueError as exc:
        raise VMError("CHECKSIG key encoding") from exc
    if len(signature) == 64:
        mode = 0
    elif len(signature) == 65 and signature[-1] in (1, 2):
        mode = signature[-1]
    else:
        return False
    if mode and context.invocation_kind != "spend":
        return False
    if mode == 2 and context.input_index >= context.output_count:
        return False
    try:
        message = context.messages[mode]
    except KeyError as exc:
        raise UnsupportedFeature(f"signing message for mode {mode:02x} is unavailable") from exc
    try:
        return key.verify(signature[:64], message)
    except ValueError:
        # Once framing and key parsing have succeeded, BIP340 scalar/point
        # noncanonicality belongs to the false-signature result.
        return False


MIN_NUMERIC_BYTES = 16
MAX_NUMERIC_BYTES = 1024
MAX_STATEHASH_ITEMS = 64
# CHECKMULTISIG (c4): the most public keys one instruction names.
MAX_CHECKMULTISIG_KEYS = 64
MAX_MUL_BYTES = 2048
BIGINT_MIN = -(1 << (8 * MAX_NUMERIC_BYTES - 1))
BIGINT_MAX = (1 << (8 * MAX_NUMERIC_BYTES - 1)) - 1

WOTS_PK_FALLBACK_STEPS = 34 * 255 + 18  # 8688 (n=32, b=8, mode=0/2)


@dataclass(frozen=True)
class WotsParams:
    hash_alg: int
    n: int
    b: int
    w: int
    mode: int
    adrs_mode: int
    target_sum: int
    len1: int
    len2: int
    chains: int
    c_t: int
    s_max: int
    grind: int

    @property
    def total_steps(self) -> int:
        return self.s_max + self.c_t + self.grind


@dataclass(frozen=True)
class TweakMerkleParams:
    hash_alg: int
    n: int
    adrs_mode: int
    hash_leaf: int


def parse_wots_params(val: int) -> WotsParams | None:
    if type(val) is not int or val < 0 or val >= (1 << 25):
        return None
    hash_alg = val & 0x3
    n_code = (val >> 2) & 0x1
    w_code = (val >> 3) & 0x3
    mode = (val >> 5) & 0x3
    adrs_mode = (val >> 7) & 0x3
    target_sum = (val >> 9) & 0xFFFF
    if hash_alg not in (0, 1) or w_code not in (0, 1, 2) or mode not in (0, 1, 2) or adrs_mode not in (0, 1):
        return None
    if (adrs_mode == 0) != (mode == 2):
        return None
    if mode == 2 and n_code != 1:
        return None
    n = 16 if n_code == 0 else 32
    b = (2, 4, 8)[w_code]
    w = 1 << b
    len1 = (8 * n) // b
    if mode == 1:
        len2 = 0
        chains = len1
        if not 1 <= target_sum <= chains * (w - 1) - 1:
            return None
        s_max = chains * (w - 1) - target_sum
        grind = 1
    else:
        if target_sum != 0:
            return None
        max_cs = len1 * (w - 1)
        len2 = (max_cs.bit_length() + b - 1) // b
        chains = len1 + len2
        s_max = chains * (w - 1)
        grind = 0
    c_t = (22 + chains * n + 9 + 63) // 64
    return WotsParams(hash_alg, n, b, w, mode, adrs_mode, target_sum,
                      len1, len2, chains, c_t, s_max, grind)


def parse_tweak_merkle_params(val: int) -> TweakMerkleParams | None:
    if type(val) is not int or val < 0 or val > 31:
        return None
    hash_alg = val & 0x3
    if hash_alg not in (0, 1):
        return None
    n = 16 if ((val >> 2) & 0x1) == 0 else 32
    adrs_mode = (val >> 3) & 0x1
    hash_leaf = (val >> 4) & 0x1
    return TweakMerkleParams(hash_alg, n, adrs_mode, hash_leaf)


def _base_2b(data: bytes, b: int, out_len: int) -> list[int]:
    if b == 8:
        res = list(data)
    elif b == 4:
        res = [nibble for byte in data for nibble in (byte >> 4, byte & 0xF)]
    elif b == 2:
        res = [(byte >> shift) & 0x3 for byte in data for shift in (6, 4, 2, 0)]
    else:
        raise VMError("invalid base_2b width")
    assert len(res) == out_len
    return res


def _hash_n(hash_alg: int, n: int, data: bytes) -> bytes:
    if hash_alg == 0:
        return sha256(data).digest()[:n]
    try:
        from blake3 import blake3
    except ImportError as exc:
        raise UnsupportedFeature("blake3 dependency is required for BLAKE3") from exc
    return blake3(data).digest()[:n]


def _minimal_signed_width(value: int) -> int:
    if value == 0:
        return 1
    if value > 0:
        return value.bit_length() // 8 + 1
    return ((-value - 1).bit_length()) // 8 + 1


def number(value: int, width: int = MIN_NUMERIC_BYTES) -> bytes:
    if type(value) is not int or width < MIN_NUMERIC_BYTES:
        raise VMError("int128 overflow")
    try:
        return value.to_bytes(width, "little", signed=True)
    except OverflowError as exc:
        raise VMError("int128 overflow") from exc


def _numeric(data: bytes) -> int:
    if not MIN_NUMERIC_BYTES <= len(data) <= MAX_NUMERIC_BYTES:
        raise VMError("numeric operand is not N")
    return int.from_bytes(data, "little", signed=True)


def _boolean(data: bytes) -> bool:
    value = _numeric(data)
    if len(data) != MIN_NUMERIC_BYTES or value not in (0, 1):
        raise VMError("noncanonical Boolean")
    return bool(value)


_U128_MASK = (1 << 128) - 1


def _unsigned(data: bytes) -> int:
    if not 0 <= len(data) <= MAX_NUMERIC_BYTES:
        raise VMError("operand is not U")
    return int.from_bytes(data, "little", signed=False)


def _unsigned_bytes(value: int, width: int = MIN_NUMERIC_BYTES) -> bytes:
    if type(value) is not int or value < 0:
        raise VMError("unsigned width")
    try:
        return value.to_bytes(width, "little", signed=False)
    except OverflowError as exc:
        raise VMError("unsigned width") from exc


def _log2_q64(x: int) -> int:
    """P03 LOG2_Q64. Not a claim of exact real-logarithm rounding."""
    if x <= 0:
        raise VMError("LOG requires x>0")
    e = x.bit_length() - 1
    k = max(127, e)
    z = x << (k - e)
    fraction = 0
    for _ in range(64):
        t = (z * z) >> k
        bit = 1 if t >= (1 << (k + 1)) else 0
        z = (t >> 1) if bit else t
        fraction = (fraction << 1) | bit
    return (e << 64) | fraction


# CHECKDATASIG profiles. Algorithm 2 is the strict prime-subgroup Ed25519
# equation, not a library's default cofactored verifier.
_ED_P = 2**255 - 19
_ED_L = 2**252 + 27742317777372353535851937790883648493
_ED_D = (-121665 * pow(121666, -1, _ED_P)) % _ED_P
_ED_I = pow(2, (_ED_P - 1) // 4, _ED_P)


def _ed_sqrt_ratio(u: int, v: int) -> int | None:
    root = pow((u * pow(v, _ED_P - 2, _ED_P)) % _ED_P, (_ED_P + 3) // 8, _ED_P)
    squared = (v * root * root) % _ED_P
    if squared == u % _ED_P:
        return root
    if squared == (-u) % _ED_P:
        return (root * _ED_I) % _ED_P
    return None


def _ed_decode(encoded: bytes) -> tuple[int, int] | None:
    if len(encoded) != 32:
        return None
    raw = int.from_bytes(encoded, "little")
    sign = raw >> 255
    y = raw & ((1 << 255) - 1)
    if y >= _ED_P:
        return None
    x = _ed_sqrt_ratio((y * y - 1) % _ED_P, (_ED_D * y * y + 1) % _ED_P)
    if x is None or (x == 0 and sign == 1):
        return None
    if (x & 1) != sign:
        x = _ED_P - x
    return (x, y)


def _ed_add(p1: tuple[int, int], p2: tuple[int, int]) -> tuple[int, int]:
    x1, y1 = p1
    x2, y2 = p2
    product = (_ED_D * x1 * x2 * y1 * y2) % _ED_P
    return (
        ((x1 * y2 + y1 * x2) * pow(1 + product, -1, _ED_P)) % _ED_P,
        ((y1 * y2 + x1 * x2) * pow(1 - product, -1, _ED_P)) % _ED_P,
    )


def _ed_mul(scalar: int, point: tuple[int, int]) -> tuple[int, int]:
    result = (0, 1)
    acc = point
    while scalar:
        if scalar & 1:
            result = _ed_add(result, acc)
        acc = _ed_add(acc, acc)
        scalar >>= 1
    return result


_ED_B = _ed_decode(bytes.fromhex(
    "5866666666666666666666666666666666666666666666666666666666666666"))
assert _ED_B is not None


def _ed_prime_nonidentity(point: tuple[int, int]) -> bool:
    return point != (0, 1) and _ed_mul(_ED_L, point) == (0, 1)


def _verify_ed25519(signature: bytes, public_key: bytes, message: bytes) -> bool:
    """A well-formed key and a 64-byte signature: does it verify?"""
    decoded_key = _ed_decode(public_key)
    commitment = _ed_decode(signature[:32])
    scalar = int.from_bytes(signature[32:], "little")
    if (decoded_key is None or commitment is None or scalar >= _ED_L or
            not _ed_prime_nonidentity(decoded_key) or
            not _ed_prime_nonidentity(commitment)):
        return False
    challenge = int.from_bytes(
        sha512(signature[:32] + public_key + message).digest(), "little") % _ED_L
    return _ed_mul(scalar, _ED_B) == _ed_add(
        commitment, _ed_mul(challenge, decoded_key))


class _Curve:
    def __init__(self, p: int, a: int, b: int, gx: int, gy: int, order: int):
        self.p, self.a, self.b, self.n = p, a, b, order
        self.g = (gx, gy)

    def _lift(self, x: int) -> int | None:
        rhs = (x * x * x + self.a * x + self.b) % self.p
        y = pow(rhs, (self.p + 1) // 4, self.p)
        return y if y * y % self.p == rhs else None

    def _add(self, p1, p2):
        if p1 is None:
            return p2
        if p2 is None:
            return p1
        (x1, y1), (x2, y2) = p1, p2
        if x1 == x2 and (y1 + y2) % self.p == 0:
            return None
        if p1 == p2:
            slope = (3 * x1 * x1 + self.a) * pow(2 * y1, -1, self.p)
        else:
            slope = (y2 - y1) * pow(x2 - x1, -1, self.p)
        x3 = (slope * slope - x1 - x2) % self.p
        return (x3, (slope * (x1 - x3) - y1) % self.p)

    def _mul(self, k: int, point):
        result = None
        while k:
            if k & 1:
                result = self._add(result, point)
            point = self._add(point, point)
            k >>= 1
        return result

    def lift_key(self, key: bytes):
        """The point of a SEC1 compressed key, or None if it is malformed."""
        if len(key) != 33 or key[0] not in (2, 3):
            return None
        x = int.from_bytes(key[1:], "big")
        if x >= self.p:
            return None
        y = self._lift(x)
        if y is None:
            return None
        if (y & 1) != (key[0] & 1):
            y = self.p - y
        return (x, y)

    def verify_digest(self, key: bytes, signature: bytes, message: bytes) -> bool:
        """Well-formed key, 64-byte low-S r||s, message is the raw digest."""
        point_q = self.lift_key(key)
        if point_q is None:
            return False
        r = int.from_bytes(signature[:32], "big")
        s = int.from_bytes(signature[32:], "big")
        if not (1 <= r < self.n and 1 <= s <= self.n // 2):
            return False
        e = int.from_bytes(message, "big")
        w = pow(s, -1, self.n)
        point = self._add(self._mul(e * w % self.n, self.g),
                          self._mul(r * w % self.n, point_q))
        return point is not None and point[0] % self.n == r


_P256 = _Curve(
    2**256 - 2**224 + 2**192 + 2**96 - 1,
    2**256 - 2**224 + 2**192 + 2**96 - 1 - 3,
    0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B,
    0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
    0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5,
    0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551)
_SECP256K1 = _Curve(
    2**256 - 2**32 - 977, 0, 7,
    0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
    0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8,
    0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141)


def _bip340_key(public_key: bytes):
    if len(public_key) != 32:
        raise VMError("CHECKDATASIG x-only key encoding")
    try:
        from coincurve import PublicKeyXOnly
    except ImportError as exc:
        raise UnsupportedFeature("coincurve 21 dependency is required for CHECKDATASIG") from exc
    try:
        return PublicKeyXOnly(public_key)
    except ValueError as exc:
        raise VMError("CHECKDATASIG x-only key encoding") from exc


def _verify_bip340_message(signature: bytes, key, message: bytes) -> bool:
    try:
        return bool(key.verify(signature, message))
    except ValueError:
        return False


# CHECKDATASIG profiles 4, 5 and 6: parameter set, key and signature bytes.
MLDSA_PROFILES = {
    4: ("ML-DSA-44", 1312, 2420),
    5: ("ML-DSA-65", 1952, 3309),
    6: ("ML-DSA-87", 2592, 4627),
}


def _verify_datasig(signature: bytes, message: bytes, public_key: bytes,
                    algorithm: int) -> bool:
    """CHECKDATASIG's check (owner decision 2026-12-15).

    The algorithm, the message width and the key are checked first: any
    of them malformed is a script error whatever the signature. The result
    is then whether the signature verifies: one that is not the profile's
    size (64 bytes; 2,420 for ML-DSA-44, 3,309 for ML-DSA-65, 4,627 for
    ML-DSA-87), the empty one included, is false with no cryptographic check, and so is a
    signature of that size that fails. CHECKDATASIG pushes the result;
    CHECKDATASIGVERIFY fails the script when it is false.
    """
    if algorithm not in (0, 1, 2, 3, 4, 5, 6):
        raise VMError("CHECKDATASIG algorithm")
    if len(message) != 32:
        raise VMError("CHECKDATASIG message width")
    if algorithm in MLDSA_PROFILES:
        # Profiles 4, 5 and 6: ML-DSA-44, ML-DSA-65 and ML-DSA-87 (FIPS 204),
        # pure, with the empty context. Every key of the set's size decodes, so the key
        # check is its size.
        name, key_bytes, signature_bytes = MLDSA_PROFILES[algorithm]
        if len(public_key) != key_bytes:
            raise VMError("CHECKDATASIG ML-DSA key encoding")
        if len(signature) != signature_bytes:
            return False
        return bool(ML_DSA(name).verify(public_key, message, signature, b""))
    if algorithm == 0:
        key = _bip340_key(public_key)
    elif algorithm == 2:
        if len(public_key) != 32 or _ed_decode(public_key) is None:
            raise VMError("CHECKDATASIG Ed25519 key encoding")
    elif (_P256 if algorithm == 1 else _SECP256K1).lift_key(public_key) is None:
        raise VMError("CHECKDATASIG key encoding")
    if len(signature) != 64:
        return False
    if algorithm == 0:
        return _verify_bip340_message(signature, key, message)
    if algorithm == 2:
        return _verify_ed25519(signature, public_key, message)
    return (_P256 if algorithm == 1 else _SECP256K1).verify_digest(
        public_key, signature, message)


# A profile's public key size, which is all CHECKDATAMULTISIG checks of a key
# its bitfield does not select.
DATA_KEY_BYTES = {0: 32, 1: 33, 2: 32, 3: 33, 4: 1312, 5: 1952, 6: 2592}


def _instruction(script: bytes, pos: int, profile: VMProfile) -> tuple[Instruction, int]:
    opcode = script[pos]
    pos += 1
    if 1 <= opcode <= 75:
        end = pos + opcode
        if end > len(script) or opcode > profile.max_element_bytes:
            raise VMError("truncated or oversized fixed push")
        return Instruction(opcode, script[pos:end]), end
    if opcode == 0x4c:
        reader = Reader(script[pos:])
        try:
            length = reader.compact_size(max_value=profile.max_element_bytes)
        except DecodeError as exc:
            raise VMError(str(exc)) from exc
        if 1 <= length <= 75:
            raise VMError("noncanonical PUSHDATA length")
        pos += reader.offset
        end = pos + length
        if end > len(script):
            raise VMError("truncated PUSHDATA")
        return Instruction(opcode, script[pos:end]), end
    return Instruction(opcode), pos


def success_scan(script: bytes, profile: VMProfile) -> bool:
    """Scan instruction boundaries only; ignore suffix immediately after success."""
    if not isinstance(script, bytes) or len(script) > profile.max_script_bytes:
        raise VMError("script exceeds explicit bound")
    pos = 0
    while pos < len(script):
        op = script[pos]
        if op == EMITLOG:
            # Simulation-only; on-chain it rejects wherever the scan reaches it,
            # including skipped arms. A success byte earlier in the scan wins.
            raise VMError("EMITLOG is invalid on-chain")
        if op == EXT2:
            if pos + 1 == len(script):
                raise VMError("truncated EXT2 selector")
            # No two-byte opcode is assigned: every ff <ext_op> is OP_SUCCESS_EXT_N.
            return True
        if op not in ASSIGNED:
            return True
        _, pos = _instruction(script, pos, profile)
    return False


def decode(script: bytes, profile: VMProfile) -> tuple[Node, ...]:
    """Decode the complete success-free script, including unreachable arms."""
    if success_scan(script, profile):
        raise VMError("automatic-success script has no ordinary AST")
    instructions = []
    pos = 0
    while pos < len(script):
        ins, pos = _instruction(script, pos, profile)
        instructions.append(ins)
    cursor = 0

    def sequence(depth: int, loop_depth: int, terminators: frozenset[int]) -> tuple[tuple[Node, ...], int | None]:
        nonlocal cursor
        if depth > profile.max_ast_depth:
            raise VMError("AST depth exceeded")
        nodes: list[Node] = []
        while cursor < len(instructions):
            ins = instructions[cursor]
            cursor += 1
            op = ins.opcode
            if op in (0x63, 0x64, 0x6a):
                if op not in terminators:
                    raise VMError("unmatched or crossing structure delimiter")
                return tuple(nodes), op
            if op in (0x61, 0x62):
                then_arm, end = sequence(depth + 1, loop_depth, frozenset((0x63, 0x64)))
                else_arm: tuple[Node, ...] = ()
                has_else = end == 0x63
                if end == 0x63:
                    else_arm, end = sequence(depth + 1, loop_depth, frozenset((0x64,)))
                if end != 0x64:
                    raise VMError("unclosed IF")
                nodes.append(Conditional(op, then_arm, else_arm, has_else))
            elif op == 0x69:
                if loop_depth >= 2:
                    raise VMError("loop nesting exceeds two")
                body, end = sequence(depth + 1, loop_depth + 1, frozenset((0x6a,)))
                if end != 0x6a:
                    raise VMError("unclosed ENUMERATE")
                nodes.append(Loop(op, body))
            else:
                nodes.append(ins)
        return tuple(nodes), None

    ast, end = sequence(0, 0, frozenset())
    assert end is None
    return ast


def _checked_cost(value: int, cap: int) -> int:
    if value > U128_MAX or value > cap:
        raise VMError("static cost exceeds bound")
    return value


def static_cost(ast: tuple[Node, ...], profile: VMProfile, *, input_count: int,
                output_count: int, initial_sizes: tuple[int, ...] = (),
                script_length: int = 0,
                field_sizes: Mapping[int, tuple[int, ...]] | None = None) -> int:
    """P05 size-aware structural charge; see ``vm_cost.static_size_cost``."""
    from .vm_cost import static_size_cost

    return static_size_cost(ast, profile, initial_sizes=initial_sizes,
                            script_length=script_length, input_count=input_count,
                            output_count=output_count, field_sizes=field_sizes).cost


def validate_invocation_inputs(script: bytes, args: tuple[bytes, ...],
                               profile: VMProfile, *, input_count: int,
                               output_count: int,
                               signing: SigningContext | None = None,
                               invocation: InvocationContext | None = None) -> tuple[bytes, ...]:
    """Check bounded invocation inputs before the instruction-boundary scan."""
    if not isinstance(script, bytes) or len(script) > profile.max_script_bytes:
        raise VMError("script exceeds explicit bound")
    if invocation is not None and not isinstance(invocation, InvocationContext):
        raise TypeError("invocation must be InvocationContext")
    if signing is not None and not isinstance(signing, SigningContext):
        raise TypeError("signing must be SigningContext")
    if type(input_count) is not int or type(output_count) is not int or not (0 <= input_count <= MAX_INPUTS and 0 <= output_count <= MAX_OUTPUTS):
        raise VMError("invalid transaction counts")
    if not isinstance(args, tuple) or len(args) > profile.max_arguments or any(
        not isinstance(arg, bytes) or len(arg) > profile.max_element_bytes for arg in args
    ):
        raise VMError("argument framing exceeds bounds")
    if invocation is not None and (invocation.input_count != input_count or
                                   invocation.output_count != output_count):
        raise VMError("invocation context disagrees with transaction counts")
    if signing is not None and invocation is not None and (
        signing.invocation_kind != invocation.invocation_kind or
        signing.input_index != invocation.input_index or
        signing.output_count != invocation.output_count
    ):
        raise VMError("signing and invocation identities disagree")
    initial = args + ((number(invocation.mint_delta),) if invocation is not None and
                      invocation.invocation_kind == "mint" else ())
    if any(len(item) > profile.max_element_bytes for item in initial):
        raise VMError("initial element exceeds bound")
    if len(initial) > profile.max_stack_items or sum(map(len, initial)) > profile.max_vm_bytes:
        raise VMError("initial stack exceeds bounds")
    if signing is not None and (signing.output_count != output_count or
                                signing.input_index >= input_count):
        raise VMError("signing context indices disagree with invocation counts")
    if signing is not None and branch_leaf_hash(script) != signing.selected_leaf_hash:
        raise VMError("selected leaf does not match script")
    return initial


def evaluate(script: bytes, args: tuple[bytes, ...], profile: VMProfile, *,
             input_count: int | None = None, output_count: int | None = None,
             field_sizes: Mapping[int, tuple[int, ...]] | None = None,
             signing: SigningContext | None = None,
             invocation: InvocationContext | None = None) -> VMResult:
    """Evaluate one invocation; caller handles witness, membership and outer checks."""
    if invocation is not None:
        if input_count is not None and input_count != invocation.input_count:
            raise VMError("input count disagrees with invocation context")
        if output_count is not None and output_count != invocation.output_count:
            raise VMError("output count disagrees with invocation context")
        input_count, output_count = invocation.input_count, invocation.output_count
    else:
        input_count = 0 if input_count is None else input_count
        output_count = 0 if output_count is None else output_count
    initial = validate_invocation_inputs(script, args, profile, input_count=input_count,
                                         output_count=output_count, signing=signing,
                                         invocation=invocation)
    if success_scan(script, profile):
        charge = _checked_cost(len(script) * profile.structural_byte_cost, profile.max_invocation_cost)
        return VMResult(True, True, charge, None)
    ast = decode(script, profile)
    if invocation is not None:
        from .vm_cost import bind_authenticated_field_sizes
        field_sizes = bind_authenticated_field_sizes(
            field_sizes, invocation, max_element_bytes=profile.max_element_bytes)
    charge = _checked_cost(len(script) * profile.structural_byte_cost + static_cost(
        ast, profile, input_count=input_count, output_count=output_count,
        initial_sizes=tuple(map(len, initial)), script_length=len(script),
        field_sizes=field_sizes), profile.max_invocation_cost)
    stack = list(initial)
    alt: list[bytes] = []
    records: list = []

    def pop() -> bytes:
        if not stack:
            raise VMError("stack underflow")
        return stack.pop()

    def push(value: bytes, *, alternate: bool = False) -> None:
        target = alt if alternate else stack
        cap = profile.max_altstack_items if alternate else profile.max_stack_items
        if len(value) > profile.max_element_bytes or len(target) >= cap or sum(map(len, stack)) + sum(map(len, alt)) + len(value) > profile.max_vm_bytes:
            raise VMError("VM stack bound exceeded")
        target.append(value)

    def require(n: int) -> None:
        if len(stack) < n:
            raise VMError("stack underflow")

    def context() -> InvocationContext:
        if invocation is None:
            raise UnsupportedFeature("introspection requires resolved invocation context")
        return invocation

    def enforce_output() -> None:
        # ENFORCEOUTPUT: [index] [state] [roots high..low] [value] template claim -> empty
        from .deferred import OutputClaim, StateAuthorization
        from . import output_template as ot
        claim = _numeric(pop())
        template_bytes = pop()
        ctx = context()
        if not 0 <= claim < 1 << 64:
            raise VMError("ENFORCEOUTPUT claim range")
        try:
            template = ot.parse_output_template(template_bytes)
        except ot.TemplateError as exc:
            raise VMError(str(exc)) from exc
        mint = ctx.invocation_kind == "mint"
        if mint and template.paths_mode == ot.PATHS_INHERIT:
            raise VMError("template inherit in mint")
        expected_value = template.value
        if template.value_mode == ot.VALUE_FROM_STACK:
            expected_value = _numeric(pop())
            if not 0 <= expected_value < 1 << 64:
                raise VMError("ENFORCEOUTPUT value range")
        pins = ot.static_pins(template)
        # Stack roots pop from the highest slot down, so scripts push them ascending.
        for slot in range(15, -1, -1):
            if template.branch_stack_mask >> slot & 1:
                root = pop()
                if len(root) != 32:
                    raise VMError("ENFORCEOUTPUT root width")
                pins.append((slot, root))
        expected_state = template.state_root
        if template.state_mode == ot.STATE_STACK:
            expected_state = pop()
            if len(expected_state) != 32:
                raise VMError("ENFORCEOUTPUT state width")
            if expected_state == bytes(32):
                raise VMError("ENFORCEOUTPUT zero state")
        candidates = range(ctx.output_count)
        if template.output_mode != ot.OUTPUT_ANY:
            index = (template.output_index if template.output_mode == ot.OUTPUT_TEMPLATE
                     else _numeric(pop()))
            if not 0 <= index < ctx.output_count:
                raise VMError("introspection index out of range")
            candidates = range(index, index + 1)
        coin = None if mint else ctx.coin(ctx.input_index)
        # BRANCHROOT: the active branch root, or the minted token's ID.
        matched = tuple(j for j in candidates if ot.output_matches(
            template, ctx.outputs[j], expected_value=expected_value,
            expected_state=expected_state, pins=pins, self_root=ctx.branch_root, coin=coin))
        if not matched:
            raise VMError("ENFORCEOUTPUT no matching output")
        if template.state_mode != ot.STATE_NONE:
            records.append(StateAuthorization(matched))
        records.append(OutputClaim(claim, matched))

    def input_view(index: int):
        try:
            return context().input(index)
        except IndexError as exc:
            raise VMError(str(exc)) from exc

    def coin_view(index: int):
        try:
            return context().coin(index)
        except IndexError as exc:
            raise VMError(str(exc)) from exc

    def read_coin_field(index: int, field: int) -> bytes:
        """READCOIN: field `field` of read coin `index`."""
        ctx = context()
        try:
            read = ctx.read(index)
        except IndexError as exc:
            raise VMError(str(exc)) from exc
        coin = read.coin
        if coin is None:
            raise UnsupportedFeature("read coin unavailable")
        if field == 0:
            return number(coin.flags)
        if field == 1:
            return number(coin.value)
        if field == 2:
            return coin.token_id if coin.flags & 1 else bytes(32)
        if field == 3:
            return coin.state_root if coin.flags & 4 else bytes(32)
        if field == 4:
            return number(len(coin.branches))
        if 5 <= field <= 8:
            if field - 5 >= len(coin.branches):
                raise VMError("read coin branch out of range")
            return coin.branches[field - 5]
        if field == 9:
            return number(len(coin.paths))
        if field == 10:
            return encode_output(coin, ctx.output_profile)
        if field == 11:
            return read.prev_txid
        if field == 12:
            return number(read.prev_index)
        raise VMError("read coin field")

    def output_view(index: int):
        try:
            return context().output(index)
        except IndexError as exc:
            raise VMError(str(exc)) from exc

    def execute(nodes: tuple[Node, ...], active_loops: int) -> int:
        for node in nodes:
            if isinstance(node, Conditional):
                condition = _boolean(pop())
                if node.opcode == 0x62:
                    condition = not condition
                signal = execute(node.then_arm if condition else node.else_arm, active_loops)
                if signal:
                    return signal
                continue
            if isinstance(node, Loop):
                bound = _numeric(pop())
                if not 0 <= bound <= 256:
                    raise VMError("loop bound outside 0..256")
                for index in range(bound):
                    push(number(index))
                    signal = execute(node.body, active_loops + 1)
                    if signal:
                        if signal > 1:
                            return signal - 1
                        break
                continue
            op = node.opcode
            if node.data is not None:
                push(node.data)
            elif op == 0x00:
                push(number(0))
            elif 0x4d <= op <= 0x5d:
                push(number(-1 if op == 0x4d else op - 0x4d))
            elif op == 0x60:
                pass
            elif op == 0x65:
                if not _boolean(pop()):
                    raise VMError("VERIFY failed")
            elif op == 0x66:
                raise VMError("RETURN executed")
            elif op == 0x6b:
                depth = _numeric(pop())
                if not 1 <= depth <= active_loops:
                    raise VMError("BREAK depth outside active loops")
                return depth
            elif op == 0x6d:
                # COND_BREAK: the depth is checked before the condition is read.
                depth = _numeric(pop())
                if not 1 <= depth <= active_loops:
                    raise VMError("COND_BREAK depth outside active loops")
                if _boolean(pop()):
                    return depth
            elif op == 0x70:
                value = pop()
                push(value, alternate=True)
            elif op == 0x71:
                if not alt:
                    raise VMError("alternate stack underflow")
                push(alt.pop())
            elif op in (0x72, 0x73, 0x74, 0x75, 0x76, 0x77):
                needed = {0x72: 2, 0x73: 2, 0x74: 3, 0x75: 4, 0x76: 6, 0x77: 4}[op]
                require(needed)
                if op == 0x72:
                    del stack[-2:]
                elif op == 0x73:
                    for value in stack[-2:].copy(): push(value)
                elif op == 0x74:
                    for value in stack[-3:].copy(): push(value)
                elif op == 0x75:
                    for value in stack[-4:-2].copy(): push(value)
                elif op == 0x76:
                    stack[-6:] = stack[-4:] + stack[-6:-4]
                else:
                    stack[-4:] = stack[-2:] + stack[-4:-2]
            elif op == 0x78:
                push(number(len(stack)))
            elif op == 0x79:
                pop()
            elif op == 0x7a:
                require(1)
                push(stack[-1])
            elif op == 0x7b:
                require(2)
                del stack[-2]
            elif op == 0x7c:
                require(2)
                push(stack[-2])
            elif op in (0x7d, 0x7e):
                index = _numeric(pop())
                if not 0 <= index < len(stack):
                    raise VMError("PICK/ROLL index out of range")
                if op == 0x7d:
                    push(stack[-1-index])
                else:
                    push(stack.pop(-1-index))
            elif op == 0x7f:
                require(3)
                stack[-3:] = stack[-2:] + stack[-3:-2]
            elif op == 0x80:
                require(2)
                stack[-2:] = stack[-2:][::-1]
            elif op == 0x81:
                require(2)
                value = stack[-1]
                push(value)
                stack[-3:] = [value, stack[-3], value]
            elif op == 0x88:
                b, a = pop(), pop()
                push(a + b)
            elif op == 0x89:
                index = _numeric(pop())
                data = pop()
                if not 0 <= index <= len(data):
                    raise VMError("SPLIT index out of range")
                push(data[:index])
                push(data[index:])
            elif op == 0x8a:
                width, value = _numeric(pop()), _numeric(pop())
                if not 0 <= width <= profile.max_element_bytes:
                    raise VMError("NUM2BIN width")
                if width == 0:
                    if value != 0:
                        raise VMError("NUM2BIN overflow")
                    push(b"")
                else:
                    try:
                        push(value.to_bytes(width, "little", signed=True))
                    except OverflowError as exc:
                        raise VMError("NUM2BIN overflow") from exc
            elif op == 0x8b:
                value = pop()
                if len(value) > MAX_NUMERIC_BYTES:
                    raise VMError("BIN2NUM width")
                n_val = int.from_bytes(value, "little", signed=True)
                out_width = max(MIN_NUMERIC_BYTES, _minimal_signed_width(n_val))
                push(number(n_val, out_width))
            elif op in (0x8d, 0x8e, 0x8f, 0x90):
                right = pop()
                if op == 0x8d:
                    push(bytes(byte ^ 255 for byte in right))
                else:
                    left = pop()
                    width = max(len(left), len(right))
                    l_pad = left.ljust(width, b"\x00")
                    r_pad = right.ljust(width, b"\x00")
                    operation = {0x8e: lambda a, b: a & b, 0x8f: lambda a, b: a | b,
                                 0x90: lambda a, b: a ^ b}[op]
                    push(bytes(operation(a, b) for a, b in zip(l_pad, r_pad)))
            elif op == 0x93:
                right, left = pop(), pop()
                low, high = sorted((left, right), key=lambda b: (int.from_bytes(b, "little"), len(b)))
                push(low)
                push(high)
            elif op == 0x94:
                shift, data = _numeric(pop()), pop()
                width = 8 * len(data)
                value = int.from_bytes(data, "little")
                if not -width < shift < width:
                    value = 0
                elif shift >= 0:
                    value = (value << shift) & ((1 << width) - 1)
                else:
                    value >>= -shift
                push(value.to_bytes(len(data), "little"))
            elif op in (0x83, 0xf9, 0xfa):  # MULMOD, MODEXP, MODINV
                # Signed N operands; the result is the residue in [0, m),
                # at the modulus's width.
                if op == 0xfa:    # a m
                    raw_m, raw_a = pop(), pop()
                elif op == 0x83:  # a b m
                    raw_m, raw_top, raw_a = pop(), pop(), pop()
                else:             # base m e
                    raw_top, raw_m, raw_a = pop(), pop(), pop()
                m = _numeric(raw_m)
                if m <= 0:
                    raise VMError("modulus must be positive")
                a = _numeric(raw_a)
                if op == 0x83:
                    result = a * _numeric(raw_top) % m
                elif op == 0xf9:
                    e = _numeric(raw_top)
                    if e < 0:
                        raise VMError("negative exponent")
                    result = pow(a, e, m)
                else:
                    try:
                        result = pow(a, -1, m)
                    except ValueError as exc:
                        raise VMError("no modular inverse") from exc
                push(result.to_bytes(len(raw_m), "little", signed=True))
            elif op == 0x97:  # POPCOUNT
                data = pop()
                push(number(sum(bin(byte).count("1") for byte in data)))
            elif op == 0x95:
                require(3)
                length = _numeric(pop())
                offset = _numeric(pop())
                data = pop()
                if offset < 0 or length < 0 or offset + length > len(data):
                    raise VMError("SLICE out of range")
                push(data[offset:offset + length])
            elif op == 0x96:
                require(4)
                length = _numeric(pop())
                offset = _numeric(pop())
                repl = pop()
                data = pop()
                if offset < 0 or length < 0 or offset + length > len(data):
                    raise VMError("SPLICE out of range")
                if len(data) - length + len(repl) > profile.max_element_bytes:
                    raise VMError("SPLICE result exceeds element limit")
                push(data[:offset] + repl + data[offset + length:])
            elif op == 0x8c:
                require(1)
                push(number(len(stack[-1])))
            elif op == 0x91 or op == 0x92:
                b, a = pop(), pop()
                equal = a == b
                if op == 0x92:
                    if not equal:
                        raise VMError("EQUALVERIFY failed")
                else:
                    push(number(int(equal)))
            elif op in (0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9d):
                raw_a = pop()
                if op == 0x9c:
                    push(number(int(not _boolean(raw_a))))
                else:
                    a = _numeric(raw_a)
                    if op == 0x9d:
                        push(number(int(a != 0)))
                    else:
                        result = {0x98: a + 1, 0x99: a - 1, 0x9a: -a, 0x9b: abs(a)}[op]
                        push(number(result, len(raw_a)))
            elif op == 0xa3:
                raw_k, raw_a = pop(), pop()
                k, a = _numeric(raw_k), _numeric(raw_a)
                a_width = len(raw_a)
                max_bits = 8 * a_width
                if k >= max_bits:
                    if a: raise VMError("MULPOW2 overflow")
                    result = 0
                elif k >= 0:
                    result = a << k
                elif k <= -max_bits:
                    result = 0
                else:
                    result = abs(a) >> -k
                    if a < 0: result = -result
                try:
                    push(result.to_bytes(a_width, "little", signed=True))
                except OverflowError as exc:
                    raise VMError("MULPOW2 overflow") from exc
            elif op in (0x9e, 0x9f, 0xa0, 0xa1, 0xa2, 0xa4, 0xa5, 0xa6, 0xa7,
                        0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae):
                raw_b, raw_a = pop(), pop()
                if op in (0xa4, 0xa5):
                    b_bool, a_bool = _boolean(raw_b), _boolean(raw_a)
                    push(number(int(a_bool and b_bool if op == 0xa4 else a_bool or b_bool)))
                else:
                    b, a = _numeric(raw_b), _numeric(raw_a)
                    width = max(len(raw_a), len(raw_b))
                    if op in (0xa1, 0xa2):
                        if b == 0:
                            raise VMError("invalid division")
                        q = (abs(a) // abs(b)) * (-1 if (a < 0) != (b < 0) else 1)
                        r = a - q * b
                        if _minimal_signed_width(q) > width:
                            raise VMError("invalid division")
                        push(number(q if op == 0xa1 else r, width))
                    elif op == 0xa0:
                        prod = a * b
                        out_width = max(width, _minimal_signed_width(prod))
                        if out_width > MAX_MUL_BYTES:
                            raise VMError("int128 overflow")
                        push(number(prod, out_width))
                    elif op in (0x9e, 0x9f, 0xad, 0xae):
                        result = {0x9e: a + b, 0x9f: a - b, 0xad: min(a, b), 0xae: max(a, b)}[op]
                        push(number(result, width))
                    else:
                        result = {
                            0xa6: int(a == b), 0xa7: int(a == b),
                            0xa8: int(a != b), 0xa9: int(a < b),
                            0xaa: int(a > b), 0xab: int(a <= b),
                            0xac: int(a >= b),
                        }[op]
                        if op == 0xa7:
                            if not result: raise VMError("NUMEQUALVERIFY failed")
                        else:
                            push(number(result))
            elif op == 0xaf:
                hi, lo, x = _numeric(pop()), _numeric(pop()), _numeric(pop())
                push(number(int(lo <= x < hi)))
            elif op in (0xb0, 0xb1):
                raw_c = pop()
                carry = _numeric(raw_c)
                raw_b, raw_a = pop(), pop()
                b, a = _unsigned(raw_b), _unsigned(raw_a)
                if len(raw_c) != MIN_NUMERIC_BYTES or carry not in (0, 1):
                    raise VMError("carry is not N(0)/N(1)")
                width = max(MIN_NUMERIC_BYTES, len(raw_a), len(raw_b))
                modulus = 1 << (8 * width)
                if op == 0xb0:
                    total = a + b + carry
                    push(_unsigned_bytes(total & (modulus - 1), width))
                    push(number(total >> (8 * width)))
                else:
                    push(_unsigned_bytes((a - b - carry) % modulus, width))
                    push(number(int(a < b + carry)))
            elif op == 0xb2:
                raw_b, raw_a = pop(), pop()
                b, a = _unsigned(raw_b), _unsigned(raw_a)
                width = max(MIN_NUMERIC_BYTES, len(raw_a), len(raw_b))
                modulus = 1 << (8 * width)
                product = a * b
                push(_unsigned_bytes(product >> (8 * width), width))
                push(_unsigned_bytes(product & (modulus - 1), width))
            elif op == 0xb3:
                push(number(_log2_q64(_numeric(pop()))))
            elif op == 0xb4:
                raw_a = pop()
                value = _numeric(raw_a)
                if value < 0:
                    raise VMError("SQRT requires x>=0")
                push(number(math.isqrt(value), len(raw_a)))
            elif op == 0xb5:
                raw_params = pop()
                adrs_base = pop()
                pk_seed = pop()
                msg = pop()
                sig = pop()
                params = parse_wots_params(_numeric(raw_params))
                if params is None:
                    raise VMError("WOTS_PK invalid params")
                if params.mode == 2:
                    if pk_seed or adrs_base or len(msg) != 32 or len(sig) != params.chains * 32:
                        raise VMError("WOTS_PK invalid untweaked operands")
                elif params.mode == 0:
                    if (len(pk_seed) != params.n or len(adrs_base) != 22
                            or adrs_base[14:22] != bytes(8) or adrs_base[9] > 254
                            or len(msg) != params.n or len(sig) != params.chains * params.n):
                        raise VMError("WOTS_PK invalid WOTS-TW operands")
                else:
                    if (len(pk_seed) != params.n or len(adrs_base) != 22
                            or adrs_base[14:22] != bytes(8) or adrs_base[9] > 249
                            or len(msg) != 32 or len(sig) != 2 + params.chains * params.n):
                        raise VMError("WOTS_PK invalid WOTS+C operands")
                seed_pad = pk_seed + bytes(64 - params.n) if params.mode != 2 else b""
                if params.mode in (0, 2):
                    msg_idx = _base_2b(msg, params.b, params.len1)
                    cs = params.len1 * (params.w - 1) - sum(msg_idx)
                    cs_idx = [(cs >> (params.b * (params.len2 - 1 - i))) & (params.w - 1)
                              for i in range(params.len2)]
                    indexes = msg_idx + cs_idx
                    sig_offset = 0
                else:
                    ctr_bytes = sig[:2]
                    grind_adrs_prefix = adrs_base[:9] + bytes([adrs_base[9] + 6])
                    hashed = _hash_n(params.hash_alg, params.n,
                                     seed_pad + grind_adrs_prefix + msg + bytes(8) + ctr_bytes)
                    indexes = _base_2b(hashed, params.b, params.chains)
                    if sum(indexes) != params.target_sum:
                        raise VMError("WOTS_PK constant sum mismatch")
                    sig_offset = 2
                tips = bytearray()
                for i in range(params.chains):
                    node = sig[sig_offset + i * params.n : sig_offset + (i + 1) * params.n]
                    if params.mode == 2:
                        for _ in range(indexes[i], params.w - 1):
                            node = _hash_n(params.hash_alg, params.n, node)
                    else:
                        adrs = bytearray(adrs_base)
                        adrs[14:18] = i.to_bytes(4, "big")
                        for j in range(indexes[i], params.w - 1):
                            adrs[18:22] = j.to_bytes(4, "big")
                            node = _hash_n(params.hash_alg, params.n, seed_pad + bytes(adrs) + node)
                    tips.extend(node)
                if params.mode == 2:
                    pk_out = _hash_n(params.hash_alg, params.n, bytes(tips))
                else:
                    pk_adrs = bytearray(adrs_base)
                    pk_adrs[9] = adrs_base[9] + 1
                    pk_adrs[14:22] = bytes(8)
                    pk_out = _hash_n(params.hash_alg, params.n, seed_pad + bytes(pk_adrs) + bytes(tips))
                push(pk_out)
            elif op == 0xb6:
                raw_params = pop()
                adrs_base = pop()
                pk_seed = pop()
                auth_path = pop()
                leaf = pop()
                params = parse_tweak_merkle_params(_numeric(raw_params))
                if params is None:
                    raise VMError("TWEAK_MERKLE invalid params")
                if (len(leaf) != params.n or len(pk_seed) != params.n
                        or len(adrs_base) != 22 or len(auth_path) % params.n != 0):
                    raise VMError("TWEAK_MERKLE invalid operand lengths")
                k = len(auth_path) // params.n
                if k > 255:
                    raise VMError("TWEAK_MERKLE auth_path exceeds 255 steps")
                if params.adrs_mode == 0:
                    start_height = adrs_base[0]
                    start_index = int.from_bytes(adrs_base[1:9], "big")
                    if start_height + k > 255:
                        raise VMError("TWEAK_MERKLE height overflow")
                else:
                    start_height = int.from_bytes(adrs_base[14:18], "big")
                    start_index = int.from_bytes(adrs_base[18:22], "big")
                    if start_height + k > 0xFFFFFFFF:
                        raise VMError("TWEAK_MERKLE height overflow")
                seed_pad = pk_seed + bytes(64 - params.n)
                node = leaf
                adrs = bytearray(adrs_base)
                if params.hash_leaf == 1:
                    node = _hash_n(params.hash_alg, params.n, seed_pad + bytes(adrs) + node)
                for j in range(k):
                    sibling = auth_path[j * params.n : (j + 1) * params.n]
                    right = ((start_index >> j) & 1) == 1
                    if params.adrs_mode == 0:
                        adrs[0] = start_height + j + 1
                        adrs[1:9] = (start_index >> (j + 1)).to_bytes(8, "big")
                    else:
                        adrs[14:18] = (start_height + j + 1).to_bytes(4, "big")
                        adrs[18:22] = (start_index >> (j + 1)).to_bytes(4, "big")
                    pair = (sibling + node) if right else (node + sibling)
                    node = _hash_n(params.hash_alg, params.n, seed_pad + bytes(adrs) + pair)
                push(node)
            elif op in (0xbd, 0xc6):
                # CHECKDATASIG pushes the result; CHECKDATASIGVERIFY pushes
                # nothing and fails when it is false.
                algorithm = _numeric(pop())
                public_key, message, signature = pop(), pop(), pop()
                verified = _verify_datasig(signature, message, public_key, algorithm)
                if op == 0xc6:
                    if not verified:
                        raise VMError("CHECKDATASIGVERIFY false")
                else:
                    push(number(int(verified)))
            elif op == 0xb7:  # KECCAK256
                push(keccak256(pop()))
            elif op in (0xb8, 0xb9):
                data = pop()
                digest = sha256(data).digest()
                push(digest if op == 0xb8 else sha256(digest).digest())
            elif op == 0xba:
                data = pop()
                try:
                    from blake3 import blake3
                except ImportError as exc:
                    raise UnsupportedFeature("blake3 dependency is required for BLAKE3") from exc
                push(blake3(data).digest())
            elif op in (0xbb, 0xbc):
                public_key, signature = pop(), pop()
                verified = _verify_checksig(signature, public_key, signing)
                if op == 0xbc:
                    if not verified:
                        raise VMError("CHECKSIGVERIFY false")
                else:
                    push(number(int(verified)))
            elif op in (0xc4, 0xc5):
                # CHECKMULTISIG(VERIFY): bitfield sig_1..sig_m key_1..key_n
                # N(m) N(n).
                n = _numeric(pop())
                m = _numeric(pop())
                if not 1 <= n <= MAX_CHECKMULTISIG_KEYS or not 1 <= m <= n:
                    raise VMError("CHECKMULTISIG counts")
                require(n + m + 1)
                keys = [pop() for _ in range(n)][::-1]
                signatures = [pop() for _ in range(m)][::-1]
                bitfield = pop()
                if any(len(key) != 32 for key in keys):
                    raise VMError("CHECKMULTISIG key width")
                if len(bitfield) != (n + 7) // 8:
                    raise VMError("CHECKMULTISIG bitfield width")
                selected = [i for i in range(8 * len(bitfield))
                            if bitfield[i // 8] >> (i % 8) & 1]
                if any(i >= n for i in selected):
                    raise VMError("CHECKMULTISIG bitfield range")
                if len(selected) != m:
                    raise VMError("CHECKMULTISIG bitfield count")
                # Each signature answers the next selected key, lowest first,
                # through CHECKSIG's own check. Every pair is checked, so a
                # malformed selected key is a script error even after a
                # signature that does not verify. The result is true when
                # all verify: CHECKMULTISIG pushes it, CHECKMULTISIGVERIFY
                # fails when it is false.
                outcome = True
                for index, signature in zip(selected, signatures):
                    if not _verify_checksig(signature, keys[index], signing):
                        outcome = False
                if op == 0xc5:
                    if not outcome:
                        raise VMError("CHECKMULTISIGVERIFY false")
                else:
                    push(number(int(outcome)))
            elif op in (0xfb, 0xfc):
                # CHECKSHRINCS: sig msg ctx key N(mode) -> Boolean; VERIFY
                # fails instead of pushing false. A malformed mode, key or
                # context is a script error; any signature that does not
                # verify is false.
                from .shrincs import CTX_MAX, PUBKEY_SIZE, verify
                mode = _numeric(pop())
                key, ctx, message, signature = pop(), pop(), pop(), pop()
                if mode not in (0, 1, 2):
                    raise VMError("CHECKSHRINCS mode")
                if len(key) != PUBKEY_SIZE:
                    raise VMError("CHECKSHRINCS key width")
                if len(ctx) > CTX_MAX:
                    raise VMError("CHECKSHRINCS context width")
                ok = verify(message, signature, ctx, key, mode)
                if op == 0xfb:
                    push(number(int(ok)))
                elif not ok:
                    raise VMError("CHECKSHRINCSVERIFY false")
            elif op in (0xfd, 0xfe):
                # CHECKDATAMULTISIG(VERIFY): bitfield sig_1..sig_m message
                # key_1..key_n N(m) N(n) N(algorithm). CHECKMULTISIG's key
                # selection over one CHECKDATASIG profile.
                algorithm = _numeric(pop())
                n = _numeric(pop())
                m = _numeric(pop())
                if algorithm not in DATA_KEY_BYTES:
                    raise VMError("CHECKDATAMULTISIG algorithm")
                if not 1 <= n <= MAX_CHECKMULTISIG_KEYS or not 1 <= m <= n:
                    raise VMError("CHECKDATAMULTISIG counts")
                require(n + m + 2)
                keys = [pop() for _ in range(n)][::-1]
                message = pop()
                signatures = [pop() for _ in range(m)][::-1]
                bitfield = pop()
                if len(message) != 32:
                    raise VMError("CHECKDATAMULTISIG message width")
                if any(len(key) != DATA_KEY_BYTES[algorithm] for key in keys):
                    raise VMError("CHECKDATAMULTISIG key width")
                if len(bitfield) != (n + 7) // 8:
                    raise VMError("CHECKDATAMULTISIG bitfield width")
                selected = [i for i in range(8 * len(bitfield))
                            if bitfield[i // 8] >> (i % 8) & 1]
                if any(i >= n for i in selected):
                    raise VMError("CHECKDATAMULTISIG bitfield range")
                if len(selected) != m:
                    raise VMError("CHECKDATAMULTISIG bitfield count")
                # Each signature answers the next selected key, lowest first,
                # through CHECKDATASIG's own check; every pair is checked, so
                # a malformed selected key is a script error even after a
                # signature that does not verify.
                outcome = True
                for index, signature in zip(selected, signatures):
                    if not _verify_datasig(signature, message, keys[index], algorithm):
                        outcome = False
                if op == 0xfe:
                    if not outcome:
                        raise VMError("CHECKDATAMULTISIGVERIFY false")
                else:
                    push(number(int(outcome)))
            elif op in (0xf7, 0xf8):
                # BLS_G1_MSM: p_1 s_1 .. p_k s_k N(k) -> G1 point.
                # BLS_PAIRING_CHECK: g1_1 g2_1 .. g1_k g2_k N(k) -> Boolean.
                from . import bls12_381
                name = "BLS_G1_MSM" if op == 0xf7 else "BLS_PAIRING_CHECK"
                cap = bls12_381.MSM_MAX_TERMS if op == 0xf7 else bls12_381.PAIRING_MAX_PAIRS
                k = _numeric(pop())
                if not 1 <= k <= cap:
                    raise VMError(f"{name} count")
                require(2 * k)
                items = [pop() for _ in range(2 * k)][::-1]
                terms = [(items[2 * j], items[2 * j + 1]) for j in range(k)]
                try:
                    if op == 0xf7:
                        push(bls12_381.g1_msm(terms))
                    else:
                        push(number(int(bls12_381.pairing_check(terms))))
                except bls12_381.BlsError as exc:
                    raise VMError(str(exc)) from None
            elif op == 0xbe:
                push(branch_leaf_hash(pop()))
            elif op == 0xbf:
                right, left = pop(), pop()
                if len(left) != 32 or len(right) != 32:
                    raise VMError("node children must be h32")
                from .signing import _branch_node
                push(_branch_node(left, right))
            elif op in (0xc0, 0xc1):
                algorithm = _numeric(pop())
                proof = pop()
                key = pop() if op == 0xc1 else None
                accumulator = pop()
                if algorithm not in range(4) or len(accumulator) != 32 or len(proof) % 32:
                    raise VMError("invalid Merkle operands")
                steps = len(proof) // 32
                if (op == 0xc0 and steps > 64) or (op == 0xc1 and
                    (not 1 <= len(key) <= 32 or steps > 8 * len(key))):
                    raise VMError("Merkle depth/key bound")
                from .signing import _tagged
                from blake3 import blake3
                for step in range(steps):
                    sibling = proof[32 * step:32 * (step + 1)]
                    if op == 0xc0:
                        left, right = sorted((accumulator, sibling), key=lambda b: int.from_bytes(b, "little"))
                    else:
                        left, right = ((sibling, accumulator) if (key[step // 8] >> (step % 8)) & 1
                                       else (accumulator, sibling))
                    pair = left + right
                    if algorithm == 0:
                        accumulator = _tagged("Lotus/branch" if op == 0xc0 else "Lotus/merkleidx",
                            b"\x01" + (b"" if op == 0xc0 else step.to_bytes(2, "little")) + pair)
                    elif algorithm == 1:
                        accumulator = blake3(pair).digest()
                    else:
                        accumulator = sha256(pair).digest()
                        if algorithm == 3:
                            accumulator = sha256(accumulator).digest()
                push(accumulator)
            elif op == 0xc2:
                mode = _numeric(pop())
                if signing is None:
                    raise UnsupportedFeature("SIGHASH requires authenticated context")
                if mode not in (0, 1, 2) or (mode and signing.invocation_kind != "spend") or (mode == 2 and signing.input_index >= signing.output_count):
                    raise VMError("invalid signing mode")
                if mode not in signing.messages:
                    raise UnsupportedFeature("signing mode message unavailable")
                push(signing.messages[mode])
            elif op == 0xc3:
                # STATEHASH: item_1..item_k N(k), item_k on top.
                k = _numeric(pop())
                if not 0 <= k <= MAX_STATEHASH_ITEMS:
                    raise VMError("STATEHASH item count")
                if k > len(stack):
                    raise VMError("stack underflow")
                items = [pop() for _ in range(k)][::-1]
                preimage = encode_compact_size(k) + b"".join(
                    encode_compact_size(len(item)) + item for item in items)
                from .signing import _tagged
                push(_tagged("Lotus/contractstate", preimage))
            elif op == 0xc7:
                require(4)
                siblings = pop()
                mask = pop()
                key = pop()
                acc = pop()
                if len(acc) != 32 or len(key) != 32 or len(mask) != 32:
                    raise VMError("SMT_ROOT operand width")
                popcount = sum(byte.bit_count() for byte in mask)
                if len(siblings) != 32 * popcount:
                    raise VMError("SMT_ROOT siblings length")
                empty_nodes = empty_smt_nodes()
                cursor = 0
                for level in range(256):
                    if (mask[level >> 3] >> (level & 7)) & 1:
                        sib = siblings[cursor:cursor + 32]
                        cursor += 32
                        if sib == empty_nodes[level]:
                            raise VMError("SMT_ROOT non-canonical empty sibling")
                    else:
                        sib = empty_nodes[level]
                    if (key[level >> 3] >> (level & 7)) & 1:
                        left, right = sib, acc
                    else:
                        left, right = acc, sib
                    acc = smt_node_hash(level, left, right)
                push(acc)
            elif op == 0xc8:
                context()
                push(number(7))
            elif op in (0xcc, 0xcd, 0xce, 0xcf):
                ctx = context()
                if ctx.transaction is None:
                    raise UnsupportedFeature("exact transaction context required")
                if op == 0xcc:
                    push(number(ctx.transaction.lock >> 8))
                elif op == 0xcd:
                    push(number(ctx.transaction.lock & 255))
                else:
                    push(ctx.txid if op == 0xce else ctx.chain_id)
            elif op == 0xc9:
                # The counts evaluate() validated against any invocation
                # context; static_cost() bounds TXINPUTCOUNT ENUMERATE by them.
                push(number(input_count))
            elif op == 0xca:
                push(number(output_count))
            elif op == 0xcb:
                push(number(context().mint_count))
            elif op == 0xd0:
                push(number(context().input_index))
            elif op == 0x85:
                # TXREADCOUNT: the read inputs; TXINPUTCOUNT never counts them.
                push(number(context().read_count))
            elif op == 0x86:
                # READCOIN: j field -> item.
                field, index = _numeric(pop()), _numeric(pop())
                push(read_coin_field(index, field))
            elif op == 0xd1:
                push(number(input_view(_numeric(pop())).flags))
            elif op in (0xd2, 0xd3, 0xd4, 0xd5):
                index = _numeric(pop())
                input_view(index)
                ctx = context()
                if ctx.transaction is None:
                    raise UnsupportedFeature("exact input context required")
                item = ctx.transaction.inputs[index]
                if op == 0xd5 and item.flags != 1:
                    raise VMError("path index at nonspend input")
                push(item.prev_txid if op == 0xd2 else number(
                    {0xd3: item.prev_index, 0xd4: item.sequence, 0xd5: item.path_index}[op]))
            elif op in (0xd8, 0xda, 0xe3, 0xe5):
                item = coin_view(_numeric(pop())) if op < 0xe0 else output_view(_numeric(pop()))
                push(number(len(item.branches if op in (0xd8, 0xe3) else item.paths)))
            elif op in (0xd9, 0xdb, 0xe4, 0xe6):
                subindex, index = _numeric(pop()), _numeric(pop())
                item = coin_view(index) if op < 0xe0 else output_view(index)
                collection = item.branches if op in (0xd9, 0xe4) else item.paths
                if not 0 <= subindex < len(collection):
                    raise VMError("field index out of range")
                value = collection[subindex]
                push(value if op in (0xd9, 0xe4) else encode_compact_size(len(value)) +
                     b"".join(encode_compact_size(i) for i in value))
            elif op in (0xdc, 0xe7):
                item = coin_view(_numeric(pop())) if op == 0xdc else output_view(_numeric(pop()))
                push(encode_output(item, context().output_profile))
            elif op == 0xd6:
                push(number(coin_view(_numeric(pop())).value))
            elif op == 0xd7:
                coin = coin_view(_numeric(pop()))
                push(coin.token_id if coin.token_id is not None else bytes(32))
            elif op == 0xdd:
                root = pop()
                coin = coin_view(_numeric(pop()))
                push(number(int(requires_branch(coin, root))))
            elif op == 0xde:
                push(number(coin_view(_numeric(pop())).flags))
            elif op == 0xdf:
                arg, wit, index = _numeric(pop()), _numeric(pop()), _numeric(pop())
                input_view(index)
                ctx = context()
                if ctx.transaction is None:
                    raise UnsupportedFeature("exact transaction context required")
                # A spend has one witness per path slot, a mint exactly one.
                witnesses = ctx.transaction.inputs[index].witnesses
                if not 0 <= wit < len(witnesses):
                    raise VMError("witness index out of range")
                arguments = witnesses[wit].arguments
                if not 0 <= arg < len(arguments):
                    raise VMError("witness argument index out of range")
                push(arguments[arg])
            elif op == 0xe0:
                push(number(output_view(_numeric(pop())).flags))
            elif op == 0xe1:
                push(number(output_view(_numeric(pop())).value))
            elif op == 0xe2:
                output = output_view(_numeric(pop()))
                push(output.token_id if output.token_id is not None else bytes(32))
            elif op == 0xe8:
                root = pop()
                output = output_view(_numeric(pop()))
                push(number(int(requires_branch(output, root))))
            elif op == 0xe9:
                root, index = pop(), _numeric(pop())
                if len(root) != 32:
                    raise VMError("exclusive root width")
                item = output_view(index)
                push(number(int(requires_branch(item, root) and any(
                    len(path) == 1 and item.branches[path[0]] == root for path in item.paths))))
            elif op == 0xea:
                root, index = pop(), _numeric(pop())
                if len(root) != 32 or context().invocation_kind != "spend":
                    raise VMError("continuation requires spend and h32")
                coin = context().coin(context().input_index)
                item = output_view(index)
                branches = list(coin.branches)
                branches[context().selected_branch_index] = root
                push(number(int(not item.flags & 2 and len(set(branches)) == len(branches)
                    and item.paths == coin.paths and item.branches == tuple(branches))))
            elif op == 0xeb:
                enforce_output()
            elif op == 0xec:
                asset = pop()
                if len(asset) != 32:
                    raise VMError("TXTOKENBALANCE asset must be 32 bytes")
                ctx = context()
                token = None if asset == bytes(32) else asset
                # Spent coins only: a mint input resolves no coin. Every output
                # counts, burn/commitment outputs included.
                push(number(sum(item.coin.value for item in ctx.inputs
                                if item.coin is not None and item.coin.token_id == token)))
                push(number(sum(item.value for item in ctx.outputs if item.token_id == token)))
            elif op == 0xed:
                root = pop()
                ctx = context()
                if ctx.invocation_kind != "spend":
                    raise VMError("STATEVERIFY requires a spend invocation")
                if len(root) != 32:
                    raise VMError("STATEVERIFY root must be 32 bytes")
                coin = ctx.coin(ctx.input_index)
                if not coin.flags & 4:
                    raise VMError("STATEVERIFY coin lacks HAS_STATE")
                if root != coin.state_root:
                    raise VMError("STATEVERIFY mismatch")
            elif op in (0xee, 0xef):
                item = coin_view(_numeric(pop())) if op == 0xee else output_view(_numeric(pop()))
                push(item.state_root if item.flags & 4 else bytes(32))
            elif op == 0xf0:
                context()
                push(script)
            elif op in (0xf3, 0xf4):
                bound, kind = _numeric(pop()), _numeric(pop())
                ctx = context()
                if ctx.transaction is None:
                    raise UnsupportedFeature("exact transaction context required")
                if op == 0xf3:
                    lock = ctx.transaction.lock
                    if kind not in (1, 2) or not 0 <= bound < 1 << 56 or lock & 255 != kind or lock >> 8 < bound:
                        raise VMError("absolute lock unsatisfied")
                else:
                    item = ctx.transaction.inputs[ctx.input_index]
                    if item.flags != 1 or kind not in (1, 2) or not 0 <= bound <= 65535 or item.sequence == 0xffffffff or bool(item.sequence & (1 << 22)) != (kind == 2) or item.sequence & 65535 < bound:
                        raise VMError("relative lock unsatisfied")
            elif op == 0xf1:
                push(number(1 if context().invocation_kind == "spend" else 3))
            elif op == 0xf2:
                push(context().branch_root)
            elif op == 0xf5:
                ctx = context()
                push(number(-1 if ctx.invocation_kind == "mint" else ctx.selected_branch_index))
            elif op == 0xf6:
                ctx = context()
                if ctx.invocation_kind == "mint":
                    # A mint's authorization is its single branch witness.
                    push(number(0))
                else:
                    path = ctx.coin(ctx.input_index).paths[ctx.selected_path_index]
                    # Path indices strictly increase, so the branch occurs once.
                    push(number(path.index(ctx.selected_branch_index)))
            else:
                raise UnsupportedFeature(f"assigned opcode {op:02x} is outside this VM slice")
        return 0

    if execute(ast, 0):
        raise VMError("BREAK escaped top level")
    if stack != [number(1)] or alt:
        raise VMError("unclean final stacks")
    return VMResult(True, False, charge, tuple(stack), tuple(records))
