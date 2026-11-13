"""D08 resource calibration: the tables in
docs/lotus-v2/research/plans/lotus-v2-resource-calibration.md.

Run from the monorepo root (standard library only, a few seconds):

    PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.resources

This module recommends, and does not freeze, the P05 numbers that were still
open: the primitive cost-unit (cu) schedule, the transaction linear cost
L(tx), the block envelope cost, the EMA shift and floor, and the block burn
floor shifts. Consensus quantities are exact integers. Prices in dollars are
labelled inputs and are floats.

Everything is computed from transaction *shapes*: byte lengths and counts.
L(tx) never depends on hash values, so a shape gives exactly the integer a
validator computes for a real transaction of that shape. ``dev_linear_cost``
reproduces the development profile's ``conservative-block-cost-1`` from the
same shapes, which checks the shape arithmetic against the published
development numbers (L = 5,437 and envelope 993 for its coinbase example).

Timings come from daemon/docs/evidence/resource-calibration/bench_cu.tsv
(Apple M5 Max, one core, lotusd 080ad66f2c). Model limits, stated once:
storage reads are priced from an assumed NVMe envelope, not measured cold;
the reference validator's speed is the M5 Max's divided by a stated factor;
blocks arrive every 120 seconds.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from math import isqrt

from .monetary import U64, U128, MAX_MONEY

ATOMS_PER_XPI = 10**6
BLOCK_SECONDS = 120
BLOCKS_PER_DAY = 86_400 // BLOCK_SECONDS  # 720

# --------------------------------------------------------------------------
# 1. Hardware envelope and the cu anchor
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Envelope:
    """The hardware a cu is calibrated against.

    1 cu is defined (P05) as one wire byte. The anchor below says how much
    CPU time one byte is worth: the time in which the reference validator can
    also take in one byte of chain data. The reference validator is a modest
    8-core server with a 1 Gbit/s link. Its CPU budget is 8 cores at half the
    M5 Max super-core speed, so 4 M5-core-seconds per second. Its byte budget
    is about 40 MB/s of new chain data (125 MB/s, a third of it for receiving
    and two thirds for relaying to peers). 4e9 ns / 4e7 bytes = 100 ns of M5
    core time per byte. Storage is priced the same way: 625,000 random reads
    a second from local NVMe is the same budget, so one read is 64 cu.
    """

    name: str = "reference validator (8 cores, 1 Gbit/s, local NVMe)"
    ns_per_cu: int = 100  # M5 Max super-core nanoseconds per cu
    margin_num: int = 3  # weights are ceil(margin * measured / ns_per_cu)
    margin_den: int = 2
    ref_core_slowdown: int = 2  # a reference core takes 2x the M5 time (estimate)
    ref_cores: int = 8
    ref_bytes_per_second: int = 40_000_000
    ref_reads_per_second: int = 625_000

    def weight(self, measured_ns: float) -> int:
        """Smallest integer cu covering margin x measured M5 time."""
        scaled = measured_ns * self.margin_num / self.margin_den / self.ns_per_cu
        return max(1, int(-(-scaled // 1)))

    @property
    def cu_per_second(self) -> int:
        """CPU throughput of the reference validator, in cu/s of pure CPU work
        at the measured (unmargined) speed: 8 cores / 2 x 1e9 ns / ns_per_cu."""
        return self.ref_cores * 10**9 // (self.ref_core_slowdown * self.ns_per_cu)

    @property
    def cu_per_read(self) -> int:
        return self.cu_per_second // self.ref_reads_per_second


ENVELOPE = Envelope()

# Median single-core M5 Max timings (ns) from bench_cu.tsv, run 2026-11-13.
# "vm/" rows are whole EvaluateVm calls; BASELINE is EvaluateVm of DROP ONE
# with one argument, subtracted to isolate one opcode.
MEASURED_NS = {
    "vm_baseline": 336.7,  # vm/baseline_drop_one
    "bip340_verify_vm": 13857.0,  # vm/checkdatasig_0_bip340
    "ecdsa_k1_verify_vm": 13605.5,  # vm/checkdatasig_3_ecdsa_k1
    "p256_verify_vm": 41255.8,  # vm/checkdatasig_1_p256
    "ed25519_verify_vm": 3275663.9,  # vm/checkdatasig_2_ed25519 (BIGNUM code)
    "ed25519_openssl_verify": 35962.0,  # raw/ed25519_openssl_verify
    "bip340_batch_8192": 6659.8,  # raw/bip340_batch_per_sig_8192
    "tagged_blake3_67": 99.6,  # tagged/67 (two compressions)
    "tagged_blake3_0": 57.3,
    "state_update_4m": 3672.3 - 101.9,  # state/update_per_key_4194304 - makecoin
    "state_update_1m": 3125.4 - 101.2,
    "mdbx_get_warm_10m": 640.0,
    "blake3_op_32": 405.1, "blake3_op_1024": 1086.2, "blake3_op_8192": 3583.8,
    "sha256_op_32": 458.1, "sha256_op_1024": 760.3, "sha256_op_8192": 2854.2,
    "hash256_op_32": 582.4, "hash256_op_1024": 870.7, "hash256_op_8192": 2965.0,
    "leafhash_op_32": 417.8, "leafhash_op_1024": 1273.2, "leafhash_op_8192": 5364.8,
    "nodehash_op": 501.0,
    "dup_copy_8192": 568.1,  # vm/dup2drop_8192
    "cat_8192": 578.1, "xor_8192": 783.2, "equal_8192": 707.2,
    "rawleftbitshift_8192": 6037.2, "num2bin_8192": 2308.5,
    "add_16": 451.2, "add_128": 813.7, "add_1024": 4021.9,
    "mul_16": 445.2, "mul_128": 1024.5, "mul_1024": 15149.8,
    "div_128_by_16": 855.7, "div_1024_by_16": 3650.1, "div_1024_by_1024": 4462.9,
    "log_16": 524.9, "log_128": 13132.6, "log_1024": 708889.6,
    "sqrt_16": 659.4, "sqrt_128": 2807.5, "sqrt_1024": 62117.4,
    "mul128wide_128": 1037.4, "mul128wide_1024": 15206.7,
    "addcarry_128": 567.5, "addcarry_1024": 1224.8,
    "bin2num_128": 608.2, "bin2num_1024": 2303.1,
    "lessthan_128": 748.9, "lessthan_1024": 3595.7,
    "merkle_step_alg0": 7280.0 / 64, "merkle_step_alg1": 4661.5 / 64,
    "merkle_step_alg2": 8089.3 / 64, "merkle_step_alg3": 15281.2 / 64,
    "loop_iteration_drop": 1125318.9 / 65536,
    "loop_iteration_dup_add_drop": 6952722.2 / 65536,
}

# --------------------------------------------------------------------------
# 2. VM opcode schedule
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class OpCharge:
    """charge = base + ceil((operand_kib * sum(operand bounds)
                            + result_kib * sum(result bounds)) / 1024)

    The coefficients are cu per KiB, not per byte: a per-byte integer
    coefficient of 1 already overprices byte copying about 25 times, so the
    granularity has to be coarser. The charge is still a nondecreasing
    function of each operand bound, as P05 requires. P05's quadratic limb
    surcharge on MUL, DIV, MOD, MUL128_WIDE, LOG and SQRT is added to the
    operand bytes before this formula, exactly as P05 states it.
    """

    base: int
    operand_kib: int = 0
    result_kib: int = 1

    def charge(self, operands: tuple[int, ...] = (), results: tuple[int, ...] = ()) -> int:
        sized = self.operand_kib * sum(operands) + self.result_kib * sum(results)
        return self.base + (sized + 1023) // 1024


DEFAULT_OP = OpCharge(1, 0, 1)  # dispatch plus copying the result
# Recommended overrides, by opcode byte. Values are fitted in fit_opcodes().
NUMERIC_ADDITIVE = (0x98, 0x99, 0x9a, 0x9b, 0x9e, 0x9f, 0xad, 0xae)
NUMERIC_COMPARE = (0x9c, 0x9d, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xab, 0xac, 0xaf)


def recommended_opcodes() -> dict[int, OpCharge]:
    ops: dict[int, OpCharge] = {}
    for op in NUMERIC_ADDITIVE:
        ops[op] = OpCharge(2, 20, 20)
    for op in NUMERIC_COMPARE:
        ops[op] = OpCharge(2, 25, 1)
    ops.update({
        0x88: OpCharge(1, 0, 1),  # CAT
        0x8a: OpCharge(2, 25, 4),  # NUM2BIN
        0x8b: OpCharge(2, 17, 17),  # BIN2NUM
        0x8d: OpCharge(1, 1, 1), 0x8e: OpCharge(1, 1, 1),  # INVERT, AND
        0x8f: OpCharge(1, 1, 1), 0x90: OpCharge(1, 1, 1),  # OR, XOR
        0x91: OpCharge(1, 1, 1), 0x92: OpCharge(1, 1, 1),  # EQUAL(VERIFY)
        0x93: OpCharge(1, 1, 1),  # LESSSWAP
        0x94: OpCharge(1, 11, 1),  # RAWLEFTBITSHIFT
        0xa0: OpCharge(2, 7, 7),  # MUL (operand includes limb surcharge)
        0xa1: OpCharge(2, 22, 22),  # DIV
        0xa2: OpCharge(2, 22, 22),  # MOD
        0xa3: OpCharge(2, 25, 25),  # MULPOW2 (not measured; numeric decode rate)
        0xb0: OpCharge(2, 9, 9), 0xb1: OpCharge(2, 9, 9),  # ADDCARRY, SUBCARRY
        0xb2: OpCharge(2, 8, 8),  # MUL128_WIDE
        0xb3: OpCharge(3, 175, 1),  # LOG (64 rounds, quadratic in limbs)
        0xb4: OpCharge(3, 34, 1),  # SQRT
        0xb8: OpCharge(3, 5, 0),  # SHA256
        0xb9: OpCharge(4, 5, 0),  # HASH256
        0xba: OpCharge(2, 11, 0),  # BLAKE3
        0xbe: OpCharge(2, 14, 0),  # LEAFHASH
        0xbf: OpCharge(3, 0, 0),  # NODEHASH
        0xc2: OpCharge(4, 0, 1),  # SIGHASH: at most 4 BLAKE3 blocks
        0xc3: OpCharge(2, 11, 0),  # STATEHASH (BLAKE3 rate over the items)
    })
    return ops


# Signature checks: one charge per check, including key parsing and, for
# CHECKSIG, the fixed signing preimage (at most four BLAKE3 blocks).
SIG_BIP340 = 210  # CHECKSIG, CHECKSIGVERIFY, CHECKDATASIG profile 0
SIG_P256 = 620  # profile 1
SIG_ED25519_TARGET = 1_700  # profile 2, for a verifier of at most ~113 us
SIG_ED25519_AS_BUILT = 49_200  # profile 2, the BIGNUM verifier at 080ad66f2c
SIG_ECDSA_K1 = 210  # profile 3
MERKLE_STEP = {0: 2, 1: 2, 2: 2, 3: 4}  # cu per proof step, by hash_alg
MERKLE_BASE = 3
INVOCATION_BASE = 6  # per invocation: scan, decode, stack setup (~337 ns)
STRUCTURAL_BYTE = 1  # P05 structural scan, per script byte (unchanged)


def checkdatasig_charge(selector: int | None, ed25519: int = SIG_ED25519_TARGET) -> int:
    """By the constant selector pushed just before CHECKDATASIG, else the most
    expensive profile (P03: a nonconstant selector pays the maximum)."""
    table = {0: SIG_BIP340, 1: SIG_P256, 2: ed25519, 3: SIG_ECDSA_K1}
    return table[selector] if selector in table else max(table.values())


def limb_surcharge(a: int, b: int | None = None) -> int:
    """P05's quadratic surcharge in operand bytes: (limbs_a*limbs_b - 1)*16,
    limbs = ceil(min(bound, 1024)/16); LOG and SQRT use limbs^2."""
    la = max(1, (min(a, 1024) + 15) // 16)
    lb = la if b is None else max(1, (min(b, 1024) + 15) // 16)
    return (la * lb - 1) * 16


def fit_opcodes(env: Envelope = ENVELOPE) -> list[tuple[str, int, int, bool]]:
    """(case, measured cu needed, scheduled cu, covered) for every measured
    opcode case: the evidence that each coefficient bounds its measurement."""
    m, base = MEASURED_NS, MEASURED_NS["vm_baseline"]
    ops = recommended_opcodes()
    need = lambda key: env.weight(m[key] - base)  # noqa: E731
    rows = []

    def row(name, key, op, operands, results):
        scheduled = ops.get(op, DEFAULT_OP).charge(operands, results)
        rows.append((name, need(key), scheduled, scheduled >= need(key)))

    for w in (128, 1024):
        row(f"ADD {w}+{w}", f"add_{w}", 0x9e, (w, w), (w,))
        row(f"MUL {w}x{w}", f"mul_{w}", 0xa0, (w, w, limb_surcharge(w, w)), (2 * w,))
        row(f"LOG {w}", f"log_{w}", 0xb3, (w, limb_surcharge(w)), (16,))
        row(f"SQRT {w}", f"sqrt_{w}", 0xb4, (w, limb_surcharge(w)), (w,))
        row(f"MUL128_WIDE {w}", f"mul128wide_{w}", 0xb2, (w, w, limb_surcharge(w, w)), (w, w))
        row(f"ADDCARRY {w}", f"addcarry_{w}", 0xb0, (w, w, 16), (w, 16))
        row(f"BIN2NUM {w}", f"bin2num_{w}", 0x8b, (w,), (w,))
        row(f"LESSTHAN {w}", f"lessthan_{w}", 0xa9, (w, w), (16,))
    row("DIV 128/16", "div_128_by_16", 0xa1, (128, 16, limb_surcharge(128, 16)), (128,))
    row("DIV 1024/16", "div_1024_by_16", 0xa1, (1024, 16, limb_surcharge(1024, 16)), (1024,))
    row("DIV 1024/1024", "div_1024_by_1024", 0xa1, (1024, 1024, limb_surcharge(1024, 1024)), (1024,))
    for n in (32, 1024, 8192):
        row(f"BLAKE3 {n}", f"blake3_op_{n}", 0xba, (n,), (32,))
        row(f"SHA256 {n}", f"sha256_op_{n}", 0xb8, (n,), (32,))
        row(f"HASH256 {n}", f"hash256_op_{n}", 0xb9, (n,), (32,))
        row(f"LEAFHASH {n}", f"leafhash_op_{n}", 0xbe, (n,), (32,))
    row("NODEHASH", "nodehash_op", 0xbf, (32, 32), (32,))
    row("DUP 8192 (copy)", "dup_copy_8192", 0x7a, (8192,), (8192, 8192))
    row("CAT 4096+4096", "cat_8192", 0x88, (4096, 4096), (8192,))
    row("XOR 8192", "xor_8192", 0x90, (8192, 8192), (8192,))
    row("EQUAL 8192", "equal_8192", 0x91, (8192, 8192), (16,))
    row("RAWLEFTBITSHIFT 8192", "rawleftbitshift_8192", 0x94, (8192, 16), (8192,))
    row("NUM2BIN to 8192", "num2bin_8192", 0x8a, (16, 16), (8192,))
    sigs = [("CHECKDATASIG BIP340", "bip340_verify_vm", SIG_BIP340),
            ("CHECKDATASIG ECDSA secp256k1", "ecdsa_k1_verify_vm", SIG_ECDSA_K1),
            ("CHECKDATASIG ECDSA P-256", "p256_verify_vm", SIG_P256),
            ("CHECKDATASIG Ed25519 (as built)", "ed25519_verify_vm", SIG_ED25519_AS_BUILT)]
    for name, key, cu in sigs:
        rows.append((name, need(key), cu, cu >= need(key)))
    for alg in range(4):
        n = env.weight(m[f"merkle_step_alg{alg}"])
        rows.append((f"MERKLEROOT step, hash_alg {alg}", n, MERKLE_STEP[alg], MERKLE_STEP[alg] >= n))
    return rows


# --------------------------------------------------------------------------
# 3. Transaction shapes and L(tx)
# --------------------------------------------------------------------------


def cs(n: int) -> int:
    """CompactSize width."""
    return 1 if n < 253 else 3 if n <= 0xFFFF else 5 if n <= 0xFFFFFFFF else 9


@dataclass(frozen=True)
class WitnessShape:
    script: int
    siblings: int = 0
    arguments: tuple[int, ...] = ()
    invocation: int = 0  # static VM charge of this invocation, cu

    @property
    def core(self) -> int:
        return cs(self.script) + self.script + cs(self.siblings) + 32 * self.siblings

    @property
    def full(self) -> int:
        return self.core + cs(len(self.arguments)) + sum(cs(a) + a for a in self.arguments)


@dataclass(frozen=True)
class OutputShape:
    token: bool = False
    state: bool = False
    burn: bool = False
    branches: int = 1
    path_entries: tuple[int, ...] = (1,)  # branch indices in each path

    @property
    def length(self) -> int:
        n = 1 + 8 + 32 * self.token + 32 * self.state
        n += cs(self.branches) + 32 * self.branches
        n += cs(len(self.path_entries)) + sum(cs(k) + k for k in self.path_entries)
        return n

    @property
    def coin_length(self) -> int:
        return 32 + 4 + cs(self.length) + self.length + 8 + 8 + 1


NATIVE = OutputShape()
TOKEN = OutputShape(token=True)


@dataclass(frozen=True)
class InputShape:
    kind: int  # 1 spend, 2 coinbase, 3 mint
    witnesses: tuple[WitnessShape, ...] = ()
    coin: OutputShape | None = None  # the spent coin's output (spends only)
    coinbase_data: int = 0

    @property
    def core(self) -> int:
        n = 32 + 4 + 4 + 1
        if self.kind == 1:
            return n + cs(0) + cs(len(self.witnesses)) + sum(w.core for w in self.witnesses)
        if self.kind == 2:
            return n + (1 if not self.coinbase_data else 1 + cs(self.coinbase_data) + self.coinbase_data)
        return n + self.witnesses[0].core

    @property
    def full(self) -> int:
        if self.kind == 2:
            return self.core
        n = 32 + 4 + 4 + 1
        ws = sum(w.full for w in self.witnesses)
        return n + (cs(0) + cs(len(self.witnesses)) + ws if self.kind == 1 else ws)


@dataclass(frozen=True)
class TxShape:
    name: str
    inputs: tuple[InputShape, ...]
    outputs: tuple[OutputShape, ...]

    @property
    def wire(self) -> int:
        return 16 + sum(i.full for i in self.inputs) + sum(o.length for o in self.outputs)

    @property
    def invocation(self) -> int:
        return sum(w.invocation for i in self.inputs for w in i.witnesses)


# Type-1 address spend: script PUSH32(key) CHECKSIG, one 64-byte signature.
TYPE1_SCRIPT = 34


def type1_invocation(ops: dict[int, OpCharge] | None = None) -> int:
    ops = recommended_opcodes() if ops is None else ops
    push = DEFAULT_OP.charge((), (32,))
    return STRUCTURAL_BYTE * TYPE1_SCRIPT + push + SIG_BIP340


def type1_spend(coin: OutputShape = NATIVE, invocation: int | None = None) -> InputShape:
    inv = type1_invocation() if invocation is None else invocation
    return InputShape(1, (WitnessShape(TYPE1_SCRIPT, 0, (64,), inv),), coin)


def payment(inputs: int = 1, outputs: int = 2, name: str | None = None) -> TxShape:
    return TxShape(name or f"{inputs}-in/{outputs}-out payment",
                   tuple(type1_spend() for _ in range(inputs)), (NATIVE,) * outputs)


def coinbase(outputs: int = 1, data: int = 0) -> TxShape:
    return TxShape(f"coinbase, {outputs} output(s)", (InputShape(2, coinbase_data=data),),
                   (NATIVE,) * outputs)


def token_transfer() -> TxShape:
    return TxShape("token transfer (1 token + 1 fee in, 2 token + 1 change out)",
                   (type1_spend(TOKEN), type1_spend()), (TOKEN, TOKEN, NATIVE))


def covenant_spend() -> TxShape:
    """A two-level covenant: 300-byte script, 4 siblings, 3 arguments,
    a few hashes, introspection and one signature: about 2,000 cu of VM."""
    inv = STRUCTURAL_BYTE * 300 + SIG_BIP340 + 1_500
    w = WitnessShape(300, 4, (64, 32, 80), inv)
    state = OutputShape(state=True, branches=2, path_entries=(1, 2))
    return TxShape("covenant spend (state coin, 2 branches)",
                   (InputShape(1, (w,), state), type1_spend()), (state, NATIVE))


def cpu_dense_spend() -> TxShape:
    """The most CPU per byte a small transaction can buy: one 27-byte script
    running 256 CHECKDATASIG (BIP340) on reused arguments in a loop."""
    body = 1 + 2 + 2 + SIG_BIP340 + 1 + 1  # DROP 3DUP ZERO CHECKDATASIG VERIFY, loop control
    inv = STRUCTURAL_BYTE * 27 + 2 + 256 * body + 4
    w = WitnessShape(27, 0, (64, 32, 32), inv)
    return TxShape("CPU-dense spend (256 signature checks)", (InputShape(1, (w,), NATIVE),), (NATIVE,))


CPU_DENSE_M5_NS = 256 * (MEASURED_NS["bip340_verify_vm"] - MEASURED_NS["vm_baseline"])
INVOCATION_CAP = 1 << 22  # suggested MAX_INVOCATION_COST (open question)
DEV_INVOCATION_CAP = 100_000_000


def max_transaction(invocation_cap: int) -> TxShape:
    """The largest transaction P05's framing caps allow: 256 spends, each with
    16 witnesses of an 8,192-byte script, 64 siblings and 64 arguments of
    8,192 bytes, each invocation at the cap; 0 outputs is invalid, so one."""
    w = WitnessShape(8192, 64, (8192,) * 64, invocation_cap)
    # 16 distinct sorted paths: the full set and the fifteen 15-element sets.
    big = OutputShape(token=True, state=True, branches=16, path_entries=(16,) + (15,) * 15)
    return TxShape("maximum framing", tuple(InputShape(1, (w,) * 16, big) for _ in range(256)),
                   (big,) * 256)


@dataclass(frozen=True)
class Schedule:
    """The outer (non-VM) part of the cu schedule: everything in L(tx) and
    C_envelope that is not an invocation's static VM charge."""

    name: str
    hash_block: int = 1  # cu per 64-byte block, 64 bytes reserved for the tag
    invocation_base: int = INVOCATION_BASE
    coin_read: int = 64  # one cold storage read to resolve a spent coin
    coin_byte: int = 1  # per resolved coin byte
    key_read: int = 64  # storage for one sparse-tree key update
    key_levels: int = 27  # collapsed sparse levels reserved per key (P05)
    path_match: int = 2  # 16x16 bitmask path/branch matching per spend
    asset_record: int = 1  # per input/output asset record, sorted model
    mint_lookup: int = 2
    envelope_tx: int = 1  # per transaction: CTOR order and duplicate-ID check

    def h(self, n: int) -> int:
        return self.hash_block * ((n + 64 + 63) // 64)

    def state_key(self, coin_len: int) -> int:
        cpu = self.h(36) + self.h(33 + cs(coin_len) + coin_len) + self.key_levels * self.h(67)
        return cpu + self.key_read


RECOMMENDED = Schedule("mainnet candidate (this note)")
RAM_UTXO = replace(RECOMMENDED, name="UTXO set in RAM (no storage reads)", coin_read=0, key_read=0)
SLOW_STORAGE = replace(RECOMMENDED, name="slow storage (4x the reads)", coin_read=256, key_read=256)


def linear_cost(tx: TxShape, s: Schedule = RECOMMENDED) -> int:
    """L(tx) under the recommended recipe. Same structure as the development
    recipe (conservative-block-cost-1) with calibrated weights, block-granular
    hashing, priced storage reads, and a linear asset model."""
    total = tx.wire + tx.invocation + 2 * s.h(112)
    spends = 0
    coinbase_tx = tx.inputs[0].kind == 2
    for inp in tx.inputs:
        total += s.h(inp.core) + s.h(inp.full)
        for w in inp.witnesses:
            total += s.invocation_base + s.h(1 + cs(w.script) + w.script) + w.siblings * s.h(65)
        if inp.kind == 1:
            spends += 1
            out = inp.coin
            total += s.coin_read + s.coin_byte * out.coin_length
            total += s.h(cs(out.length) + out.length) + s.h(inp.core + cs(out.length) + out.length)
            total += s.path_match + s.state_key(out.coin_length)
        elif inp.kind == 3:
            total += s.h(0) + s.mint_lookup
    trees = 4 if coinbase_tx else 6
    total += (trees * max(len(tx.inputs), 1) + 2 * max(len(tx.outputs), 1)) * s.h(66)
    for out in tx.outputs:
        total += s.h(cs(out.length) + out.length)
        if not out.burn:
            total += s.state_key(out.coin_length)
    total += s.asset_record * (len(tx.inputs) + len(tx.outputs) + spends)
    if total > U64:
        raise ValueError("transaction linear cost exceeds u64")
    return total


def envelope_cost(tx_count: int, frame_bytes: int, s: Schedule = RECOMMENDED) -> int:
    """C_envelope: header and count bytes, frame prefixes, per-transaction
    order/duplicate check, the transaction tree (2N-1 nodes and a count
    wrapper), the state root and the three header hashes."""
    if tx_count < 1:
        raise ValueError("a block has a coinbase")
    total = 134 + 4 + frame_bytes + s.envelope_tx * tx_count
    total += (2 * tx_count - 1) * s.h(65) + s.h(37)
    total += sum(s.h(n) for n in (130, 116, 50, 64))
    return total


def dev_linear_cost(tx: TxShape) -> int:
    """The development profile's conservative-block-cost-1 (all four
    coefficients 1) from a shape; reproduces block_cost.py's integers."""
    h = lambda n: 1 + n + 64  # noqa: E731
    key = lambda n: h(36) + h(33 + cs(n) + n) + 27 * h(67)  # noqa: E731
    total = tx.wire + tx.invocation + 2 * h(112)
    spends = 0
    for inp in tx.inputs:
        total += h(inp.core) + h(inp.full)
        for w in inp.witnesses:
            total += h(1 + cs(w.script) + w.script) + w.siblings * h(65)
        if inp.kind == 1:
            spends += 1
            out = inp.coin
            total += out.coin_length + h(cs(out.length) + out.length)
            total += h(inp.core + cs(out.length) + out.length) + 256 + key(out.coin_length)
        elif inp.kind == 3:
            total += h(0)
    trees = 4 if tx.inputs[0].kind == 2 else 6
    total += (trees * max(len(tx.inputs), 1) + 2 * max(len(tx.outputs), 1)) * h(66)
    for out in tx.outputs:
        total += h(cs(out.length) + out.length)
        if not out.burn:
            total += key(out.coin_length)
    r = len(tx.inputs) + len(tx.outputs)
    return total + r * r + r + spends


def dev_envelope_cost(tx_count: int, frame_bytes: int) -> int:
    h = lambda n: 1 + n + 64  # noqa: E731
    return (138 + frame_bytes + tx_count * tx_count + tx_count + (2 * tx_count - 1) * h(65)
            + h(37) + sum(h(n) for n in (130, 116, 50, 64)))


def standin_linear_cost(tx: TxShape) -> int:
    """The daemon's placeholder: bytes + 64 x (inputs + outputs)."""
    return tx.wire + 64 * (len(tx.inputs) + len(tx.outputs))


def standin_envelope_cost(tx_count: int) -> int:
    return 138 + 64 * tx_count


def dev_invocation_type1() -> int:
    """The development schedule's charge for the type-1 script: 34 structural
    bytes, PUSH32 (base 1 + 32 result bytes), CHECKSIG (50,000 + 64 + 32 + 16)."""
    return 34 + (1 + 32) + (50_000 + 64 + 32 + 16)


# --------------------------------------------------------------------------
# 4. Burn floor parameters, EMA and the block requirement
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Burn:
    name: str
    knee: int = 18
    w: int = 10
    e_min: int = 1 << 34
    e0: int = 1 << 34
    s_lin: int = 32
    s_quad: int = 32

    def tx_cost(self, linear: int) -> int:
        if not 0 <= linear <= U64:
            raise ValueError("L out of range")
        c = linear + ((linear * linear) >> self.knee)
        if c > U64:
            raise ValueError("C_tx exceeds u64")
        return c

    def required(self, block_cost: int, ema: int) -> int:
        return ((block_cost * max(ema, self.e_min)) >> self.s_lin) + ((block_cost * block_cost) >> self.s_quad)

    def next_ema(self, ema: int, block_cost: int) -> int:
        e = ema - (ema >> self.w) + (block_cost >> self.w)
        if e > U64:
            raise ValueError("EMA exceeds u64")
        return e


REC_100K = Burn("recommended")
REC_1K = Burn("case C: E_min 2^28 for the 1,000 atoms/kB floor", e_min=1 << 28, e0=1 << 28)
DEV = Burn("development-profile shifts (64, 32), E_min 65,536", 17, 10, 65_536, 65_536, 64, 32)
TOY = Burn("lotusd toy values (32, 60), w 2, E_min 4", 16, 2, 4, 4, 32, 60)
CASES = (
    ("A: recommended, MIN_FEE_PER_KB 100,000", None, 100_000),
    ("B: recommended shifts, MIN_FEE_PER_KB 1,000", None, 1_000),
    ("C: E_min 2^28, MIN_FEE_PER_KB 1,000", "REC_1K", 1_000),
)
ALTERNATIVES = (
    replace(REC_100K, name="stronger spike guard (30, 30)", s_lin=30, s_quad=30, e_min=1 << 32, e0=1 << 32),
    replace(REC_100K, name="softer (33, 34)", s_lin=33, s_quad=34, e_min=1 << 35, e0=1 << 35),
    replace(REC_100K, name="elastic bursts (31, 34)", s_lin=31, s_quad=34, e_min=1 << 33, e0=1 << 33),
)


def cases() -> tuple[tuple[str, Burn, int], ...]:
    return tuple((label, REC_1K if b == "REC_1K" else REC_100K, fee) for label, b, fee in CASES)


def byte_fee(size: int, fee_per_kb: int) -> int:
    return (size * fee_per_kb + 999) // 1000


@dataclass(frozen=True)
class Issuance:
    """Set A subsidy per block at the points the simulation uses (atoms)."""

    launch: int = 150_378 * ATOMS_PER_XPI  # B_0 + T_g at block 1
    year4: int = 55_006 * ATOMS_PER_XPI + 378 * ATOMS_PER_XPI  # B at end of year 4 + T_g
    tail: int = 378 * ATOMS_PER_XPI  # T_g, after the bootstrap
    tail_min: int = 94_500_000  # T_min
    dust: int = 54_600  # recommended DUST_LIMIT


SET_A = Issuance()
PRICES = (0.002, 0.02, 0.2)
# (label, burn parameters, MIN_FEE_PER_KB): the recommendation at the
# recommended fee floor, the same shifts at the spec's fee floor, and a lower
# E_min that keeps payments at the spec's byte floor.
FEE_FLOORS = (100_000, 1_000)
DESIGN_TPS = 100_000


@dataclass(frozen=True)
class BlockOutcome:
    tps: float
    txs: int
    block_cost: int
    ema: int
    min_fee: int  # per payment
    burned_min: int  # ceil(G/2) with every payment at the minimum fee
    required: int  # R
    fee_needed: int  # per payment so that users fund R, at least min_fee
    coinbase_k: int
    payout_min_fees: int  # entitlement - U_required if users pay only the minimum
    payout_users_pay: int  # entitlement - U_required if users pay fee_needed


def block_outcome(tps: float, burn: Burn, fee_per_kb: int, subsidy: int,
                  ema: int | None = None, tx: TxShape | None = None,
                  s: Schedule = RECOMMENDED, cb: TxShape | None = None) -> BlockOutcome:
    """One block of payments at `tps`. With ema=None the EMA is at its steady
    state for that load (E = C_block)."""
    tx = payment() if tx is None else tx
    cb = coinbase(4) if cb is None else cb
    n = int(round(tps * BLOCK_SECONDS))
    c_tx = burn.tx_cost(linear_cost(tx, s))
    frames = cs(cb.wire) + n * cs(tx.wire)
    cost = envelope_cost(n + 1, frames, s) + burn.tx_cost(linear_cost(cb, s)) + n * c_tx
    e = cost if ema is None else ema
    r = burn.required(cost, e)
    fee = byte_fee(tx.wire, fee_per_kb)
    g = n * fee
    burned = g - g // 2
    k = byte_fee(cb.wire + 134 + 4 + frames, fee_per_kb)
    payout_min = subsidy + g // 2 - max(k, max(0, r - burned))
    fee_needed = fee
    if n and r > burned:
        fee_needed = max(fee, -(-2 * r // n))
    g2 = n * fee_needed
    payout_pay = subsidy + g2 // 2 - max(k, max(0, r - (g2 - g2 // 2)))
    return BlockOutcome(tps, n, cost, e, fee, burned, r, fee_needed, k, payout_min, payout_pay)


# --------------------------------------------------------------------------
# 5. EMA scenarios
# --------------------------------------------------------------------------


def block_cost_at(tps: float, burn: Burn, s: Schedule = RECOMMENDED) -> int:
    return block_outcome(tps, burn, 100_000, 0, ema=0, s=s).block_cost


def run_ema(burn: Burn, loads: list[int]) -> list[int]:
    """E after each block for a sequence of block costs, from E_0."""
    e, out = burn.e0, []
    for c in loads:
        e = burn.next_ema(e, c)
        out.append(e)
    return out


def scenarios(burn: Burn, days: int = 10) -> dict[str, list[int]]:
    n = days * BLOCKS_PER_DAY
    quiet = block_cost_at(1, burn)  # 1 tx/s background
    empty = block_cost_at(0, burn)
    design = block_cost_at(DESIGN_TPS, burn)
    spike = [quiet] * n
    spike[BLOCKS_PER_DAY] = 10 * design
    attack = [quiet] * BLOCKS_PER_DAY + [2 * design] * BLOCKS_PER_DAY + [quiet] * (n - 2 * BLOCKS_PER_DAY)
    return {
        "empty chain (coinbase only)": [empty] * n,
        "steady 1 tx/s": [quiet] * n,
        "steady 10,000 tx/s": [block_cost_at(10_000, burn)] * n,
        "100,000 tx/s target from genesis": [design] * n,
        "one 10x-design block on day 2": spike,
        "attacker at 2x design for day 2": attack,
    }


# --------------------------------------------------------------------------
# 6. Bounds
# --------------------------------------------------------------------------


def ema_reachable_bound(burn: Burn, budget: int = MAX_MONEY, blocks: int = 1 << 32) -> int:
    """Upper bound on E after at most `blocks` blocks that burn at most
    `budget` atoms in total, from E_0.

    With a = 2^-w, the integer update gives E' <= (1-a)E + aC + 1, so
    E_n <= E_0 + a * sum(d_k C_k) + 2^w with d_k = (1-a)^(n-1-k). By
    Cauchy-Schwarz, sum(d_k C_k) <= sqrt(sum d_k^2) sqrt(sum C_k^2), and
    sum d_k^2 <= 1/(a(2-a)) <= 1/a. Each block burns at least
    C_k^2 >> s_quad >= C_k^2 / 2^s_quad - 1, so sum C_k^2 <= 2^s_quad
    (budget + blocks). Together E_n <= E_0 + sqrt((budget + blocks)
    2^(s_quad - w)) + 2^w. 2^32 blocks is about 16,000 years.
    """
    if burn.s_quad < burn.w:
        raise ValueError("bound assumes s_quad >= w")
    return burn.e0 + isqrt((budget + blocks) << (burn.s_quad - burn.w)) + 1 + (1 << burn.w)


def liveness(burn: Burn, issuance: Issuance = SET_A, fee_per_kb: int = 100_000,
             cb: TxShape | None = None, s: Schedule = RECOMMENDED) -> dict[str, int | bool]:
    """A coinbase-only block stays affordable from the tail floor at every
    EMA reachable with all the money there can ever be (2^62 atoms)."""
    cb = coinbase(4) if cb is None else cb
    cost = envelope_cost(1, cs(cb.wire), s) + burn.tx_cost(linear_cost(cb, s))
    e_max = ema_reachable_bound(burn)
    r = burn.required(cost, e_max)
    k = byte_fee(cb.wire + 134 + 4 + cs(cb.wire), fee_per_kb)
    payout = issuance.tail_min - max(k, r)
    return {"coinbase_block_cost": cost, "e_max": e_max, "required": r, "k": k,
            "payout": payout, "ok": payout >= len(cb.outputs) * issuance.dust}


MAX_PAYABLE = U64 + MAX_MONEY * 0xFFFFFFFF  # S + G: u64 subsidy, < 2^32 fees of <= 2^62


def precheck_threshold(burn: Burn) -> int:
    """The smallest power of two T such that no block with C_block >= T can
    be paid: R >= C^2 >> s_quad, and BurnedFees + U <= S + G <= MAX_PAYABLE
    < 2^95. A node may reject such a block before computing R. For s_quad <=
    33, T = 2^64, so every other block has C*E <= (2^64-1)^2 < 2^128 and
    C^2 < 2^128: u128 arithmetic suffices for the whole floor."""
    t = 64
    while ((1 << t) * (1 << t)) >> burn.s_quad <= MAX_PAYABLE:
        t += 1
    return 1 << t


def integer_bounds(burn: Burn) -> dict[str, int]:
    c_max = precheck_threshold(burn)
    return {
        "c_precheck": c_max,
        "product_lin_bits": ((c_max - 1) * U64).bit_length(),
        "product_quad_bits": ((c_max - 1) ** 2).bit_length(),
        "r_at_precheck_bits": ((c_max * c_max) >> burn.s_quad).bit_length(),
        "max_payable_bits": MAX_PAYABLE.bit_length(),
        "ema_next_max_bits": (U64 - (U64 >> burn.w) + ((c_max - 1) >> burn.w)).bit_length(),
        "ema_reachable_bits": ema_reachable_bound(burn).bit_length(),
    }


# --------------------------------------------------------------------------
# 7. Report
# --------------------------------------------------------------------------


def xpi(atoms: int) -> float:
    return atoms / ATOMS_PER_XPI


def _fmt(x: float) -> str:
    if x == 0:
        return "0"
    if abs(x) >= 100:
        return f"{x:,.0f}"
    if abs(x) >= 1:
        return f"{x:,.2f}"
    return f"{x:.2g}"


def shape_rows(s: Schedule = RECOMMENDED, burn: Burn = REC_100K):
    shapes = [payment(), payment(2, 2), payment(10, 1, "10-input consolidation"),
              payment(100, 1, "100-input consolidation"), payment(256, 1, "256-input consolidation"),
              token_transfer(), covenant_spend(), coinbase(1), coinbase(4)]
    rows = []
    for t in shapes:
        lin = linear_cost(t, s)
        rows.append((t.name, t.wire, lin, burn.tx_cost(lin), standin_linear_cost(t)))
    return rows


def usd(atoms: int, price: float) -> float:
    return atoms * price / ATOMS_PER_XPI


def price_rows(burn: Burn, fee_per_kb: int, loads=(1, 1_000, 10_000, 100_000, 200_000)):
    """(tps, fee per payment atoms, R atoms, launch payout, tail payout) with
    users paying what the floor needs; dollars follow by multiplying."""
    rows = []
    for tps in loads:
        launch = block_outcome(tps, burn, fee_per_kb, SET_A.launch)
        tail = block_outcome(tps, burn, fee_per_kb, SET_A.tail)
        rows.append((tps, launch.fee_needed, launch.required, launch.payout_users_pay,
                     tail.payout_users_pay, launch.min_fee))
    return rows


def attack_day(burn: Burn, multiple: int = 2, background_tps: float = 1) -> dict[str, int]:
    """A day of blocks at `multiple` x the design load, starting from a quiet
    chain at steady state. Sums R; the attacker's fees are 2R (half burned,
    half to miners) if the attacker does not mine."""
    quiet = block_cost_at(background_tps, burn)
    att = multiple * block_cost_at(DESIGN_TPS, burn)
    e = max(burn.e0, quiet)
    for _ in range(20 * BLOCKS_PER_DAY):
        e = burn.next_ema(e, quiet)
    burned, start = 0, e
    for _ in range(BLOCKS_PER_DAY):
        burned += burn.required(att, e)
        e = burn.next_ema(e, att)
    pay = burn.tx_cost(linear_cost(payment()))
    marginal = ((max(e, burn.e_min) * pay) >> burn.s_lin) + ((2 * att * pay) >> burn.s_quad)
    return {"e_start": start, "e_end": e, "burned_per_day": burned,
            "honest_payment_marginal_burn": marginal}


def cpu_dense_row(burn: Burn, fee_per_kb: int) -> dict[str, int]:
    t = cpu_dense_spend()
    lin = linear_cost(t)
    c = burn.tx_cost(lin)
    fee_min = byte_fee(t.wire, fee_per_kb)
    floor_burn = (c * burn.e_min) >> burn.s_lin  # its share at a quiet chain
    fee_needed = max(fee_min, 2 * floor_burn)
    txs_to_saturate = int(ENVELOPE.ref_cores * 10**9 * BLOCK_SECONDS
                          / (ENVELOPE.ref_core_slowdown * CPU_DENSE_M5_NS))
    return {"wire": t.wire, "L": lin, "C_tx": c, "fee_min": fee_min,
            "fee_needed": fee_needed, "txs_per_block_to_saturate": txs_to_saturate,
            "fees_per_day": fee_needed * txs_to_saturate * BLOCKS_PER_DAY}


def max_block_for_budget(burn: Burn, budget: int, ema: int = 0) -> int:
    """Largest C_block whose floor R is at most `budget` atoms."""
    lo, hi = 0, 1 << 64
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if burn.required(mid, ema) <= budget:
            lo = mid
        else:
            hi = mid - 1
    return lo


def worst_verify_seconds(block_cost: int) -> float:
    """Reference-validator seconds for a block made entirely of CPU-dense
    spends (the most CPU per cu found), all 8 cores busy."""
    ns_per_cu = CPU_DENSE_M5_NS / REC_100K.tx_cost(linear_cost(cpu_dense_spend()))
    return block_cost * ns_per_cu * ENVELOPE.ref_core_slowdown / ENVELOPE.ref_cores / 1e9


def w_rows(ws=(8, 10, 12)):
    rows = []
    for w in ws:
        b = replace(REC_100K, w=w)
        a = attack_day(b)
        rows.append((w, (1 << w) * BLOCK_SECONDS / 3600, a["e_end"], a["burned_per_day"],
                     ema_reachable_bound(b)))
    return rows


def report() -> str:
    out: list[str] = []
    p = out.append
    env = ENVELOPE
    p(f"Envelope: {env.name}; 1 cu = {env.ns_per_cu} ns of M5 Max core time, "
      f"margin {env.margin_num}/{env.margin_den}; reference CPU {env.cu_per_second:,} cu/s; "
      f"one storage read = {env.cu_per_read} cu")
    p("\nOpcode fit: case | cu needed (margin x measured) | scheduled | covered")
    for name, need, sched, ok in fit_opcodes():
        p(f"  {name:34s} {need:>8,} {sched:>8,} {'yes' if ok else 'NO'}")
    p(f"\nTransaction shapes: name | wire bytes | L | C_tx (knee {REC_100K.knee}) | stand-in L")
    for row in shape_rows():
        p(f"  {row[0]:44s} {row[1]:>7,} {row[2]:>10,} {row[3]:>12,} {row[4]:>9,}")
    pay = payment()
    p(f"\nPayment L by storage model: recommended {linear_cost(pay):,}, RAM {linear_cost(pay, RAM_UTXO):,}, "
      f"slow {linear_cost(pay, SLOW_STORAGE):,}; development recipe {dev_linear_cost(replace_inv(pay, dev_invocation_type1())):,}")
    for n in (1, 120, 12_000_000):
        p(f"  envelope N={n:,}: recommended {envelope_cost(n, 3 * n):,}, development "
          f"{dev_envelope_cost(n, 3 * n):,}, stand-in {standin_envelope_cost(n):,}")
    p("\nKnee: share of L added by the quadratic term")
    for knee in (16, 17, 18, 19):
        b = replace(REC_100K, knee=knee)
        cells = []
        for t in (payment(), payment(10, 1), payment(100, 1), payment(256, 1)):
            lin = linear_cost(t)
            cells.append(f"{100 * (b.tx_cost(lin) - lin) / lin:.1f}%")
        p(f"  knee {knee}: payment {cells[0]}, 10-in {cells[1]}, 100-in {cells[2]}, 256-in {cells[3]}")
    for label, burn, fee_kb in cases():
        p(f"\nBlocks, {label} (S_lin {burn.s_lin}, S_quad {burn.s_quad}, E_min 2^{burn.e_min.bit_length() - 1})")
        for tps in (0, 1, 100, 1_000, 10_000, 100_000, 200_000):
            o = block_outcome(tps, burn, fee_kb, SET_A.tail)
            p(f"  {tps:>7,} tx/s: C {o.block_cost:.3e}, R {_fmt(xpi(o.required))} XPI, min-fee burn "
              f"{_fmt(xpi(o.burned_min))} XPI, fee/payment {o.fee_needed:,} atoms "
              f"(min {o.min_fee:,}); tail payout if users pay: {_fmt(xpi(o.payout_users_pay))} XPI")
    p("\nSpike cost from a quiet chain (E at E_min), R in XPI")
    for burn in (REC_100K, REC_1K, *ALTERNATIVES, DEV, TOY):
        cells = []
        for mult in (1, 2, 10):
            o = block_outcome(DESIGN_TPS * mult, burn, 100_000, SET_A.launch, ema=0)
            cells.append(f"{mult}x: {_fmt(xpi(o.required))}")
        p(f"  {burn.name:44s} " + "; ".join(cells))
    design = block_cost_at(DESIGN_TPS, REC_100K)
    p(f"Design block (100,000 tx/s): {design:.4e} cu; all-CPU-dense verification on the reference "
      f"validator {worst_verify_seconds(design):.0f} s")
    for label, budget in (("launch subsidy", SET_A.launch), ("tail subsidy", SET_A.tail)):
        c = max_block_for_budget(REC_100K, budget)
        p(f"  one {label} burned buys C {c:.3e} ({c / design:.2f} x design), worst verification "
          f"{worst_verify_seconds(c):.0f} s")
    p("\nEMA scenarios (recommended): E after day 1, 2, 3, 5, 10 (cu)")
    for name, loads in scenarios(REC_100K).items():
        e = run_ema(REC_100K, loads)
        pts = [e[d * BLOCKS_PER_DAY - 1] for d in (1, 2, 3, 5, 10)]
        p(f"  {name:36s} " + ", ".join(f"{v:.3e}" for v in pts))
    p("\nLiveness (coinbase with 4 outputs, every EMA reachable with 2^62 atoms):")
    for burn in (REC_100K, REC_1K, *ALTERNATIVES, DEV, TOY):
        lv = liveness(burn)
        p(f"  {burn.name:44s} E_max 2^{lv['e_max'].bit_length()}, R {lv['required']:,} atoms, "
          f"payout from T_min {_fmt(xpi(lv['payout']))} XPI, ok {lv['ok']}")
    p("\nFee per payment and coinbase payout, users paying what the floor needs")
    for label, burn, fkb in cases():
        p(f"  {label}")
        for tps, fee, r, launch, tail, fmin in price_rows(burn, fkb):
            dollars = " / ".join(f"${usd(fee, pr):.6f}" for pr in PRICES)
            p(f"    {tps:>7,} tx/s: fee {fee:,} atoms (min {fmin:,}) = {dollars}; R {_fmt(xpi(r))} XPI; "
              f"payout launch {_fmt(xpi(launch))} XPI, tail {_fmt(xpi(tail))} XPI")
    for burn in (REC_100K, REC_1K):
        a = attack_day(burn)
        p(f"\nAttack, 2x design for one day ({burn.name}): E {a['e_start']:.3e} -> {a['e_end']:.3e}, "
          f"burned {_fmt(xpi(a['burned_per_day']))} XPI/day = "
          + " / ".join(f"${usd(a['burned_per_day'], pr):,.0f}" for pr in PRICES)
          + f"; honest payment marginal burn {a['honest_payment_marginal_burn']:,} atoms")
    for label, burn, fkb in cases():
        d = cpu_dense_row(burn, fkb)
        p(f"CPU-dense spam ({label}): wire {d['wire']}, L {d['L']:,}, C_tx {d['C_tx']:,}, "
          f"fee min {d['fee_min']:,} needed {d['fee_needed']:,} atoms; saturating the reference CPU "
          f"needs {d['txs_per_block_to_saturate']:,} tx/block, {_fmt(xpi(d['fees_per_day']))} XPI/day")
    p("\nEMA shift: w | window hours | E after a 2x-design attack day | burned that day XPI | E_max")
    for w, hours, e_end, burned, e_max in w_rows():
        p(f"  w={w}: {hours:.1f} h, E {e_end:.3e}, burned {_fmt(xpi(burned))}, E_max 2^{e_max.bit_length()}")
    for cap in (INVOCATION_CAP, DEV_INVOCATION_CAP):
        t = max_transaction(cap)
        lin = linear_cost(t)
        p(f"Largest transaction, invocation cap {cap:,}: wire {t.wire:,} B, L 2^{lin.bit_length()}, "
          f"C_tx 2^{REC_100K.tx_cost(lin).bit_length()}")
    p("\nInteger bounds (recommended): " + ", ".join(f"{k} {v if k == 'c_precheck' else v}"
                                                   for k, v in integer_bounds(REC_100K).items()))
    return "\n".join(out)


def replace_inv(tx: TxShape, invocation: int) -> TxShape:
    """The same shape with every witness's invocation charge replaced."""
    ins = tuple(replace(i, witnesses=tuple(replace(w, invocation=invocation) for w in i.witnesses))
                for i in tx.inputs)
    return replace(tx, inputs=ins)


if __name__ == "__main__":
    print(report())
