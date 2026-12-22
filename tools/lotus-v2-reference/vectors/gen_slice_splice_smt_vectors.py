"""Shared test vectors for SLICE (0x95), SPLICE (0x96), and SMT_ROOT (0xc7).

Covers:
- Precomputed EMPTY_SMT_NODE[0..3], EMPTY_SMT_NODE[255], empty tree root, and
  tagged-hash helpers (Lotus/smt-node, Lotus/smt-key, Lotus/smt-leaf).
- SLICE (0x95): valid, edge, MAX_ELEMENT_BYTES, negative/OOB, underflow.
- SPLICE (0x96): valid replace/insert/delete/grow/shrink, MAX_ELEMENT_BYTES
  boundary (8192 ok, 8193 error), negative/OOB, underflow.
- SMT_ROOT (0xc7): empty, single-entry, multi-entry (membership, non-membership,
  atomic update), full 256-sibling (8192 B), non-canonical empty sibling
  rejection, truncated/trailing sibling rejection, bad operand lengths, underflow.
- Static cost & size-pass bounds: constant vs dynamic len for SLICE/SPLICE,
  loop fixed-width non-widening vs loop widening, and fixed 515 cu SMT_ROOT.

Writes slice_splice_smt_vectors.json next to this file. Run from
tools/lotus-v2-reference:

    PYTHONPATH=. python3 vectors/gen_slice_splice_smt_vectors.py
"""

from __future__ import annotations

import json
from pathlib import Path

import blake3

from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.signing import _tagged
from lotus_v2_reference.vm import decode, evaluate, number
from lotus_v2_reference.vm_cost import static_size_cost

OUTPUT_FILE = Path(__file__).resolve().parent / "slice_splice_smt_vectors.json"
MAX_ELEMENT_BYTES = 8192

OP_SLICE = 0x95
OP_SPLICE = 0x96
OP_SMT_ROOT = 0xC7


def push_bytes(data: bytes) -> bytes:
    n = len(data)
    if n == 0:
        return b"\x4c\x00"
    if n <= 75:
        return bytes([n]) + data
    if n < 253:
        return b"\x4c" + bytes([n]) + data
    return b"\x4c\xfd" + n.to_bytes(2, "little") + data


def literal(value: int) -> bytes:
    if value == 0:
        return b"\x00"
    if value == -1:
        return b"\x4d"
    if 1 <= value <= 16:
        return bytes([0x4D + value])
    return push_bytes(number(value))


# --------------------------------------------------------------------------
# Independent SMT reference implementation for vector generation
# --------------------------------------------------------------------------

def ref_smt_node(level: int, left: bytes, right: bytes) -> bytes:
    return _tagged("Lotus/smt-node", bytes((1, level)) + left + right)


def ref_smt_key(payload: bytes) -> bytes:
    return _tagged("Lotus/smt-key", payload)


def ref_smt_leaf(payload: bytes) -> bytes:
    return _tagged("Lotus/smt-leaf", payload)


def ref_empty_nodes() -> list[bytes]:
    nodes = [b"\x00" * 32]
    for s in range(255):
        nodes.append(ref_smt_node(s, nodes[-1], nodes[-1]))
    return nodes


EMPTY_NODES = ref_empty_nodes()
EMPTY_ROOT = ref_smt_node(255, EMPTY_NODES[255], EMPTY_NODES[255])


class SparseMerkleTree:
    """Minimal bottom-up 256-level SMT matching SMT_ROOT (0xc7)."""

    def __init__(self) -> None:
        self.leaves: dict[bytes, bytes] = {}

    def set(self, key: bytes, leaf: bytes) -> None:
        assert len(key) == 32 and len(leaf) == 32
        if leaf == EMPTY_NODES[0]:
            self.leaves.pop(key, None)
        else:
            self.leaves[key] = leaf

    @staticmethod
    def _bit(key: bytes, level: int) -> int:
        return (key[level >> 3] >> (level & 7)) & 1

    def _subtree(self, level: int, entries: list[tuple[bytes, bytes]]) -> bytes:
        """Compute node hash at height `level` (0 = leaf, 256 = root).
        Note: key bits are indexed from leaf (s=0) to root (s=255), so
        at height `level`, the split bit is `s = level - 1`."""
        if not entries:
            return EMPTY_ROOT if level == 256 else EMPTY_NODES[level]
        if level == 0:
            assert len(entries) == 1
            return entries[0][1]
        s = level - 1
        left_entries = [e for e in entries if self._bit(e[0], s) == 0]
        right_entries = [e for e in entries if self._bit(e[0], s) == 1]
        left = self._subtree(s, left_entries)
        right = self._subtree(s, right_entries)
        return ref_smt_node(s, left, right)

    def root(self) -> bytes:
        return self._subtree(256, list(self.leaves.items()))

    def prove(self, key: bytes) -> tuple[bytes, bytes, bytes]:
        """Return (leaf32, mask32, siblings) for `key`."""
        assert len(key) == 32
        leaf = self.leaves.get(key, EMPTY_NODES[0])
        mask = bytearray(32)
        sibs = bytearray()
        entries = list(self.leaves.items())
        # Collect siblings top-down, then emit in ascending level order 0..255.
        level_sibs: dict[int, bytes] = {}
        cur = entries
        for s in range(255, -1, -1):
            b = self._bit(key, s)
            same = [e for e in cur if self._bit(e[0], s) == b]
            other = [e for e in cur if self._bit(e[0], s) != b]
            sib = self._subtree(s, other)
            if sib != EMPTY_NODES[s]:
                level_sibs[s] = sib
            cur = same
        for s in range(256):
            if s in level_sibs:
                mask[s >> 3] |= 1 << (s & 7)
                sibs.extend(level_sibs[s])
        return leaf, bytes(mask), bytes(sibs)


# --------------------------------------------------------------------------
# Vector builders
# --------------------------------------------------------------------------

def _run_and_cost(script: bytes, args: tuple[bytes, ...], *,
                  expect_valid: bool,
                  expected_top: bytes | None = None,
                  expect_error: str | None = None) -> dict:
    profile = approved_vm_profile()
    ast = decode(script, profile)
    size_charge = static_size_cost(
        ast, profile, initial_sizes=tuple(len(a) for a in args),
        script_length=len(script), input_count=1, output_count=1)
    static_cost = len(script) * profile.structural_byte_cost + size_charge.cost
    exit_bounds = list(size_charge.state.main) if (size_charge.state and size_charge.state.main is not None) else None

    if expect_valid:
        res = evaluate(script, args, profile)
        assert res.success and not res.automatic, f"expected success, got {res}"
        if expected_top is not None:
            assert res.stack is not None and res.stack[-1] == expected_top, (
                f"mismatch: got {res.stack[-1].hex() if res.stack else None}, expected {expected_top.hex()}")
        assert res.charged_cost == static_cost, f"cost mismatch: {res.charged_cost} != {static_cost}"
    else:
        try:
            evaluate(script, args, profile)
        except Exception as exc:
            if expect_error is not None:
                assert expect_error in str(exc), f"expected {expect_error!r} in {str(exc)!r}"
        else:
            raise AssertionError("expected VMError, but script succeeded")

    row: dict = {
        "script_hex": script.hex(),
        "args_hex": [a.hex() for a in args],
        "valid": expect_valid,
        "static_cost": static_cost,
        "exit_bounds": exit_bounds,
    }
    if expect_valid and expected_top is not None:
        row["expected_result_hex"] = expected_top.hex()
    if not expect_valid and expect_error is not None:
        row["error_reason"] = expect_error
    return row


def build_slice_vectors() -> list[dict]:
    # Script for stack-driven SLICE: args = [bytes, N(off), N(len)], script = SLICE <expected> EQUAL
    # For clean result-checking vectors, script = SLICE (0x95) for error cases, or SLICE DUP SIZE DROP ...
    # Simpler: for valid vectors, evaluate `SLICE` alone (valid final stack check needs truthy top,
    # so for empty-bytes result we check `SLICE <expected> EQUAL` or return raw result via `SLICE <expected> EQUAL`).
    # Let's include direct-stack args and a script `95 <expected> 91` for valid cases, and `95` for error cases.
    # Actually, `95` with `expected_result_hex` works for all non-empty truthy results, and for empty/zero
    # results we can use `95 <expected> 91` (SLICE <expected> EQUAL). Even better: EVERY valid execution
    # vector uses `95` if we check `SLICE <expected> EQUAL`, OR we provide `bytes_hex`, `offset`, `length`
    # directly alongside `script_hex` so C++ and TS can test both the raw opcode and the full script!
    sample = bytes.fromhex("0011223344556677")
    max_buf = bytes((i * 37) & 0xFF for i in range(MAX_ELEMENT_BYTES))
    cases: list[tuple[str, bytes, int, int, bool, str | None]] = [
        ("middle", sample, 2, 3, True, None),
        ("full", sample, 0, len(sample), True, None),
        ("prefix", sample, 0, 4, True, None),
        ("suffix", sample, 5, 3, True, None),
        ("zero_len_start", sample, 0, 0, True, None),
        ("zero_len_middle", sample, 4, 0, True, None),
        ("zero_len_end", sample, len(sample), 0, True, None),
        ("empty_input_zero", b"", 0, 0, True, None),
        ("max_element_full", max_buf, 0, MAX_ELEMENT_BYTES, True, None),
        ("max_element_tail_32", max_buf, MAX_ELEMENT_BYTES - 32, 32, True, None),
        ("err_neg_offset_zero_len", sample, -1, 0, False, "SLICE out of range"),
        ("err_neg_offset", sample, -1, 1, False, "SLICE out of range"),
        ("err_neg_length", sample, 0, -1, False, "SLICE out of range"),
        ("err_offset_gt_len", sample, len(sample) + 1, 0, False, "SLICE out of range"),
        ("err_off_plus_len_oob", sample, 6, 3, False, "SLICE out of range"),
        ("err_empty_len_1", b"", 0, 1, False, "SLICE out of range"),
        ("err_huge_offset", sample, 1 << 120, 1, False, "SLICE out of range"),
        ("err_huge_length", sample, 0, 1 << 120, False, "SLICE out of range"),
    ]
    out = []
    for name, data, off, length, valid, err in cases:
        expected = data[off:off + length] if valid else None
        args = (data, number(off), number(length))
        if valid:
            if len(expected) <= 64:
                script = bytes([OP_SLICE]) + push_bytes(expected) + b"\x91"
            else:
                digest = blake3.blake3(expected).digest()
                script = bytes([OP_SLICE, 0xBA]) + push_bytes(digest) + b"\x91"
        else:
            script = bytes([OP_SLICE])
        row = _run_and_cost(script, args, expect_valid=valid,
                            expected_top=number(1) if valid else None,
                            expect_error=err)
        row.update({
            "name": name,
            "bytes_hex": data.hex() if len(data) <= 64 else f"<repeat:{len(data)}>",
            "bytes_len": len(data),
            "offset": off,
            "length": length,
        })
        if valid:
            row["slice_result_hex"] = expected.hex() if len(expected) <= 64 else None
            row["slice_result_blake3"] = blake3.blake3(expected).hexdigest()
            row["slice_result_len"] = len(expected)
        # Keep JSON compact for 8192-byte buffers: store full hex only for small cases or keep args_hex?
        # Keep args_hex intact so every vector is directly executable without special decoding!
        out.append(row)

    # Stack underflow case
    underflow = _run_and_cost(bytes([OP_SLICE]), (sample, number(0)),
                              expect_valid=False, expect_error="stack underflow")
    underflow["name"] = "err_stack_underflow"
    out.append(underflow)
    return out


def build_splice_vectors() -> list[dict]:
    sample = bytes.fromhex("0011223344556677")
    max_buf = bytes((i * 29) & 0xFF for i in range(MAX_ELEMENT_BYTES))
    cases: list[tuple[str, bytes, bytes, int, int, bool, str | None]] = [
        ("replace_same_width", sample, bytes.fromhex("aabbcc"), 2, 3, True, None),
        ("insert_start", sample, bytes.fromhex("ff"), 0, 0, True, None),
        ("insert_middle", sample, bytes.fromhex("eeff"), 4, 0, True, None),
        ("insert_end", sample, bytes.fromhex("dd"), len(sample), 0, True, None),
        ("delete_middle", sample, b"", 2, 4, True, None),
        ("delete_all", sample, b"", 0, len(sample), True, None),
        ("grow_middle", sample, bytes.fromhex("aabbccdd"), 3, 1, True, None),
        ("shrink_middle", sample, bytes.fromhex("aa"), 1, 5, True, None),
        ("empty_insert", b"", bytes.fromhex("1234"), 0, 0, True, None),
        ("max_element_exact_replace", max_buf, b"\xaa" * 32, 100, 32, True, None),
        ("max_element_exact_grow", max_buf[:-2], b"\xbb\xcc", 10, 0, True, None),
        ("err_exceeds_max_by_1_insert", max_buf, b"\x01", 0, 0, False, "SPLICE result exceeds element limit"),
        ("err_exceeds_max_by_1_replace", max_buf, b"\xaa" * 33, 100, 32, False, "SPLICE result exceeds element limit"),
        ("err_exceeds_max_half_plus_half", b"\x11" * 4096, b"\x22" * 4097, 0, 0, False, "SPLICE result exceeds element limit"),
        ("err_neg_offset", sample, b"\xaa", -1, 0, False, "SPLICE out of range"),
        ("err_neg_length", sample, b"\xaa", 0, -1, False, "SPLICE out of range"),
        ("err_off_gt_len", sample, b"\xaa", len(sample) + 1, 0, False, "SPLICE out of range"),
        ("err_off_plus_len_oob", sample, b"\xaa", 6, 3, False, "SPLICE out of range"),
    ]
    out = []
    for name, data, repl, off, length, valid, err in cases:
        expected = (data[:off] + repl + data[off + length:]) if valid else None
        args = (data, repl, number(off), number(length))
        if valid:
            # For 8192-byte result, verify via BLAKE3 so script stays small (< MAX_SCRIPT_BYTES).
            if len(expected) <= 64:
                script = bytes([OP_SPLICE]) + push_bytes(expected) + b"\x91"
            else:
                digest = blake3.blake3(expected).digest()
                script = bytes([OP_SPLICE, 0xBA]) + push_bytes(digest) + b"\x91"
        else:
            script = bytes([OP_SPLICE])
        row = _run_and_cost(script, args, expect_valid=valid,
                            expected_top=number(1) if valid else None,
                            expect_error=err)
        row.update({
            "name": name,
            "bytes_len": len(data),
            "repl_len": len(repl),
            "offset": off,
            "length": length,
        })
        if valid:
            row["splice_result_hex"] = expected.hex() if len(expected) <= 64 else None
            row["splice_result_blake3"] = blake3.blake3(expected).hexdigest()
            row["splice_result_len"] = len(expected)
        out.append(row)

    underflow = _run_and_cost(bytes([OP_SPLICE]), (sample, b"\xaa", number(0)),
                              expect_valid=False, expect_error="stack underflow")
    underflow["name"] = "err_stack_underflow"
    out.append(underflow)
    return out


def build_smt_vectors() -> list[dict]:
    out = []

    def add_smt_case(name: str, leaf: bytes, key: bytes, mask: bytes, siblings: bytes,
                     valid: bool, expected_root: bytes | None = None,
                     err: str | None = None) -> None:
        args = (leaf, key, mask, siblings)
        script = (bytes([OP_SMT_ROOT]) + push_bytes(expected_root) + b"\x91"
                  if valid else bytes([OP_SMT_ROOT]))
        row = _run_and_cost(script, args, expect_valid=valid,
                            expected_top=number(1) if valid else None,
                            expect_error=err)
        row.update({
            "name": name,
            "popcount": sum(b.bit_count() for b in mask),
            "siblings_len": len(siblings),
        })
        if valid and expected_root is not None:
            row["expected_root_hex"] = expected_root.hex()
        out.append(row)

    # 1. Empty tree proofs (zero key and arbitrary key)
    k_zero = b"\x00" * 32
    k_arb = ref_smt_key(b"alice")
    add_smt_case("empty_tree_zero_key", EMPTY_NODES[0], k_zero, b"\x00" * 32, b"", True, EMPTY_ROOT)
    add_smt_case("empty_tree_arbitrary_key", EMPTY_NODES[0], k_arb, b"\x00" * 32, b"", True, EMPTY_ROOT)

    # 2. Single-entry tree: membership & non-membership
    t1 = SparseMerkleTree()
    leaf_alice = ref_smt_leaf(b"balance:100")
    t1.set(k_arb, leaf_alice)
    r1 = t1.root()
    l_a, m_a, s_a = t1.prove(k_arb)
    assert m_a == b"\x00" * 32 and s_a == b""
    add_smt_case("single_entry_membership", l_a, k_arb, m_a, s_a, True, r1)

    k_bob = ref_smt_key(b"bob")
    l_b, m_b, s_b = t1.prove(k_bob)
    assert l_b == EMPTY_NODES[0] and sum(x.bit_count() for x in m_b) == 1
    add_smt_case("single_entry_non_membership", l_b, k_bob, m_b, s_b, True, r1)

    # 3. Multi-entry tree with forced divergence at levels 0, 7, 8, and 255
    t_multi = SparseMerkleTree()
    k0 = bytes([0x00] * 32)
    k1 = bytes([0x01] + [0x00] * 31)          # differs from k0 at level 0
    k2 = bytes([0x80] + [0x00] * 31)          # differs from k0 at level 7
    k3 = bytes([0x00, 0x01] + [0x00] * 30)    # differs from k0 at level 8
    k4 = bytes([0x00] * 31 + [0x80])          # differs from k0 at level 255
    k_absent = bytes([0x01, 0x01] + [0x00] * 30)

    for idx, (k, label) in enumerate((
        (k0, b"v0"), (k1, b"v1"), (k2, b"v2"), (k3, b"v3"), (k4, b"v4")
    )):
        t_multi.set(k, ref_smt_leaf(label))
    r_multi = t_multi.root()

    for label, k in (("k0", k0), ("k1", k1), ("k2", k2), ("k3", k3), ("k4", k4), ("absent", k_absent)):
        lv, mk, sb = t_multi.prove(k)
        add_smt_case(f"multi_entry_{label}", lv, k, mk, sb, True, r_multi)

    # Atomic update of k0: same (key, mask, siblings) with new leaf produces new root
    lv0, mk0, sb0 = t_multi.prove(k0)
    new_leaf_k0 = ref_smt_leaf(b"v0_updated")
    t_multi.set(k0, new_leaf_k0)
    r_multi_updated = t_multi.root()
    add_smt_case("multi_entry_k0_atomic_update", new_leaf_k0, k0, mk0, sb0, True, r_multi_updated)

    # 4. Full 256-sibling proof (8,192 B == MAX_ELEMENT_BYTES, popcount = 256)
    full_key = ref_smt_key(b"full-256-key")
    full_leaf = ref_smt_leaf(b"full-256-leaf")
    full_mask = b"\xff" * 32
    full_sibs = b"".join(ref_smt_leaf(f"sib-{s}".encode()) for s in range(256))
    assert len(full_sibs) == MAX_ELEMENT_BYTES
    # Compute expected root directly
    acc = full_leaf
    for s in range(256):
        sib = full_sibs[32 * s:32 * (s + 1)]
        assert sib != EMPTY_NODES[s]
        if (full_key[s >> 3] >> (s & 7)) & 1:
            acc = ref_smt_node(s, sib, acc)
        else:
            acc = ref_smt_node(s, acc, sib)
    add_smt_case("full_256_siblings_8192b", full_leaf, full_key, full_mask, full_sibs, True, acc)

    # 5. Rejection: non-canonical empty sibling at level 0, level 1, level 255, and mid-proof
    m_lvl0 = bytes([0x01] + [0x00] * 31)
    add_smt_case("err_non_canonical_empty_level_0", leaf_alice, k_arb, m_lvl0,
                 EMPTY_NODES[0], False, err="SMT_ROOT non-canonical empty sibling")

    m_lvl1 = bytes([0x02] + [0x00] * 31)
    add_smt_case("err_non_canonical_empty_level_1", leaf_alice, k_arb, m_lvl1,
                 EMPTY_NODES[1], False, err="SMT_ROOT non-canonical empty sibling")

    m_lvl255 = bytes([0x00] * 31 + [0x80])
    add_smt_case("err_non_canonical_empty_level_255", leaf_alice, k_arb, m_lvl255,
                 EMPTY_NODES[255], False, err="SMT_ROOT non-canonical empty sibling")

    m_two = bytes([0x05] + [0x00] * 31)  # levels 0 and 2
    add_smt_case("err_non_canonical_empty_mid_proof", leaf_alice, k_arb, m_two,
                 ref_smt_leaf(b"valid-s0") + EMPTY_NODES[2], False,
                 err="SMT_ROOT non-canonical empty sibling")

    # 6. Rejection: truncated and trailing siblings
    add_smt_case("err_truncated_siblings_missing_one", leaf_alice, k_arb, m_two,
                 ref_smt_leaf(b"only-one"), False, err="SMT_ROOT siblings length")
    add_smt_case("err_truncated_siblings_odd_bytes", leaf_alice, k_arb, m_lvl0,
                 b"\xaa" * 31, False, err="SMT_ROOT siblings length")
    add_smt_case("err_trailing_siblings_zero_mask", leaf_alice, k_arb, b"\x00" * 32,
                 ref_smt_leaf(b"extra"), False, err="SMT_ROOT siblings length")
    add_smt_case("err_trailing_siblings_extra_byte", leaf_alice, k_arb, m_lvl0,
                 ref_smt_leaf(b"valid") + b"\x00", False, err="SMT_ROOT siblings length")

    # 7. Rejection: bad operand lengths
    add_smt_case("err_bad_leaf_len_31", b"\x11" * 31, k_arb, b"\x00" * 32, b"", False,
                 err="SMT_ROOT operand width")
    add_smt_case("err_bad_leaf_len_33", b"\x11" * 33, k_arb, b"\x00" * 32, b"", False,
                 err="SMT_ROOT operand width")
    add_smt_case("err_bad_key_len_16", leaf_alice, b"\x22" * 16, b"\x00" * 32, b"", False,
                 err="SMT_ROOT operand width")
    add_smt_case("err_bad_mask_len_31", leaf_alice, k_arb, b"\x00" * 31, b"", False,
                 err="SMT_ROOT operand width")

    # 8. Rejection: stack underflow
    underflow = _run_and_cost(bytes([OP_SMT_ROOT]), (leaf_alice, k_arb, b"\x00" * 32),
                              expect_valid=False, expect_error="stack underflow")
    underflow["name"] = "err_stack_underflow"
    out.append(underflow)
    return out


def build_static_cost_vectors() -> list[dict]:
    """Static-cost and loop-widening vectors on the approved schedule."""
    cases = []

    def add_cost_case(name: str, script: bytes, initial_sizes: tuple[int, ...],
                      expected_exit_bounds: list[int] | None,
                      expected_static_cost: int | None = None) -> None:
        profile = approved_vm_profile()
        ast = decode(script, profile)
        sc = static_size_cost(
            ast, profile, initial_sizes=initial_sizes,
            script_length=len(script), input_count=1, output_count=1)
        total_cost = len(script) * profile.structural_byte_cost + sc.cost
        actual_bounds = list(sc.state.main) if (sc.state and sc.state.main is not None) else None
        assert actual_bounds == expected_exit_bounds, (
            f"{name}: bounds {actual_bounds} != {expected_exit_bounds}")
        if expected_static_cost is not None:
            assert total_cost == expected_static_cost, (
                f"{name}: cost {total_cost} != {expected_static_cost}")
        cases.append({
            "name": name,
            "script_hex": script.hex(),
            "initial_sizes": list(initial_sizes),
            "static_cost": total_cost,
            "vm_cost": sc.cost,
            "structural_cost": len(script),
            "exit_bounds": actual_bounds,
        })

    # SLICE with constant len=16 on 4096-byte arg: result bound = 16, SLICE cost = 1 + ceil(16/1024) = 2
    # script: ZERO (00) SIXTEEN (5d) SLICE (95)
    add_cost_case("slice_const_len_tightens_bound",
                  b"\x00\x5d\x95", (4096,), [16],
                  expected_static_cost=3 + 2 + 2 + 2)

    # SLICE with constant len=100 > bound(bytes)=64: result bound = min(100, 64) = 64
    add_cost_case("slice_const_len_clamped_to_data_bound",
                  b"\x00" + literal(100) + b"\x95", (64,), [64])

    # SLICE with non-constant len (from arg): result bound = 4096, SLICE cost = 1 + ceil(4096/1024) = 5
    add_cost_case("slice_dynamic_len_keeps_data_bound",
                  b"\x95", (4096, 16, 16), [4096],
                  expected_static_cost=1 + 5)

    # SPLICE with constant len=16 and 16-byte repl on 256-byte buf: bound stays 256
    add_cost_case("splice_const_len_same_width",
                  b"\x00\x5d\x96", (256, 16), [256],
                  expected_static_cost=3 + 2 + 2 + 2)

    # SPLICE with non-constant len on 256-byte buf and 16-byte repl: bound grows to 272
    add_cost_case("splice_dynamic_len_adds_bounds",
                  b"\x96", (256, 16, 16, 16), [272],
                  expected_static_cost=1 + 2)

    # SPLICE with constant len = MAX_ELEMENT_BYTES + 1 (8193): exceeds limit, falls back to data + repl
    # Script: ZERO PUSH16(N(8193)) SPLICE DUP CAT on (2000, 100) -> bound 2100, DUP -> [2100, 2100], CAT -> [4200]
    add_cost_case("splice_const_len_above_max_element_falls_back",
                  b"\x00" + literal(MAX_ELEMENT_BYTES + 1) + b"\x96\x7a\x88",
                  (2000, 100), [4200],
                  expected_static_cost=41)

    # Loop with fixed-width SPLICE (const len=16, repl=16) on 256-byte buf: NO widening!
    # Initial stack: [buf(256)]
    # Script: FOUR (51) ENUMERATE (69) -> stack [buf(256), idx(16)]
    #   DROP (79) PUSH16(repl) ZERO (00) SIXTEEN (5d) SPLICE (96) -> [buf(256)]
    # ENDENUMERATE (6a)
    loop_fixed = b"\x51\x69\x79" + push_bytes(b"\xaa" * 16) + b"\x00\x5d\x96\x6a"
    add_cost_case("splice_loop_fixed_width_no_widening",
                  loop_fixed, (256,), [256])

    # Loop with dynamic-len SPLICE on 256-byte buf: WIDENS buf to MAX_ELEMENT_BYTES (8192)!
    # Initial stack: [buf(256)]
    # Script: FOUR (51) ENUMERATE (69) -> [buf, idx]
    #   DROP PUSH16(repl) ZERO (00) SIXTEEN (5d) 1ADD (98, makes len non-literal) SPLICE (96)
    # ENDENUMERATE (6a)
    loop_dyn = b"\x51\x69\x79" + push_bytes(b"\xaa" * 16) + b"\x00\x5d\x98\x96\x6a"
    add_cost_case("splice_loop_dynamic_len_widens_to_8192",
                  loop_dyn, (256,), [MAX_ELEMENT_BYTES])

    # Loop with growing constant-len SPLICE (len=8, repl=16) on 256-byte buf: WIDENS to 8192!
    loop_grow = b"\x51\x69\x79" + push_bytes(b"\xaa" * 16) + b"\x00\x55\x96\x6a"
    add_cost_case("splice_loop_growing_const_len_widens_to_8192",
                  loop_grow, (256,), [MAX_ELEMENT_BYTES])

    # SMT_ROOT fixed cost 515 cu regardless of siblings size (0 B vs 8192 B), result bound = 32
    add_cost_case("smt_root_fixed_515_empty_siblings",
                  b"\xc7", (32, 32, 32, 0), [32],
                  expected_static_cost=1 + 515)
    add_cost_case("smt_root_fixed_515_full_8192_siblings",
                  b"\xc7", (32, 32, 32, MAX_ELEMENT_BYTES), [32],
                  expected_static_cost=1 + 515)
    # Chained SMT_ROOT -> BLAKE3 confirms result bound is 32 (BLAKE3(32B) = 2 + ceil(11*32/1024) = 3)
    add_cost_case("smt_root_result_bound_32_into_blake3",
                  b"\xc7\xba", (32, 32, 32, 64), [32],
                  expected_static_cost=2 + 515 + 3)

    return cases


def generate() -> dict:
    table_digest = blake3.blake3(b"".join(EMPTY_NODES)).hexdigest()
    return {
        "schema": "lotus/slice-splice-smt-vectors/1",
        "opcodes": {
            "SLICE": "95",
            "SPLICE": "96",
            "SMT_ROOT": "c7",
        },
        "smt_constants": {
            "tags": {
                "node": "Lotus/smt-node",
                "key": "Lotus/smt-key",
                "leaf": "Lotus/smt-leaf",
            },
            "empty_smt_node_0_to_3": [EMPTY_NODES[i].hex() for i in range(4)],
            "empty_smt_node_255": EMPTY_NODES[255].hex(),
            "empty_smt_root": EMPTY_ROOT.hex(),
            "empty_smt_table_blake3": table_digest,
            "tagged_hash_samples": {
                "smt_key_alice": ref_smt_key(b"alice").hex(),
                "smt_leaf_balance_100": ref_smt_leaf(b"balance:100").hex(),
                "smt_node_level_0_zeros": ref_smt_node(0, EMPTY_NODES[0], EMPTY_NODES[0]).hex(),
            },
        },
        "slice": build_slice_vectors(),
        "splice": build_splice_vectors(),
        "smt_root": build_smt_vectors(),
        "static_cost": build_static_cost_vectors(),
    }


def main() -> None:
    data = generate()
    OUTPUT_FILE.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {OUTPUT_FILE}")
    print("EMPTY_SMT_NODE[0..3]:")
    for i, h in enumerate(data["smt_constants"]["empty_smt_node_0_to_3"]):
        print(f"  [{i}]   {h}")
    print(f"EMPTY_SMT_NODE[255]:")
    print(f"  [255] {data['smt_constants']['empty_smt_node_255']}")
    print(f"EMPTY_SMT_ROOT:")
    print(f"  root  {data['smt_constants']['empty_smt_root']}")
    print(f"EMPTY_SMT_TABLE_BLAKE3: {data['smt_constants']['empty_smt_table_blake3']}")
    print(f"Counts: slice={len(data['slice'])}, splice={len(data['splice'])}, "
          f"smt_root={len(data['smt_root'])}, static_cost={len(data['static_cost'])}")


if __name__ == "__main__":
    main()
