"""D08 resource calibration: the tables in
docs/lotus/research/plans/lotus-v2-resource-calibration.md.

Run from the monorepo root (standard library only, a few seconds):

    PYTHONPATH=tools/lotus-v2-reference python3 -m lotus_v2_reference.resources

This module recommends, and does not freeze, the P05 numbers that were still
open: the primitive cost-unit (cu) schedule, the transaction linear cost
L(tx), the block envelope cost, the EMA shift and floor, and the block burn
floor shifts. Consensus quantities are exact integers. Prices in dollars are
labelled inputs and are floats.

The block burn floor this module calibrated (section 4: `Burn.required`,
`block_outcome`, the G3 threshold and the precheck) was removed from the
rules on 2026-12-06 and is a rule of no network: a block owes the fee floor
of `monetary.fee_floor` and burns half of its fees. Those functions are kept
only as the record of the calibration.

The outer schedule this module calibrated (`Schedule`, `linear_cost`: hashes,
coin reads, coin bytes, state keys) was replaced on 2026-12-11. The launch
rule is `launch_linear_cost`: 2 cu per wire byte plus the static charge of the
scripts a transaction reveals, and nothing else. The opcode charges, C_tx and
the EMA are unchanged; the price of a cost unit is the consensus fee floor
(`monetary.fee_floor`) and the relay fee built on it (`monetary.relay_fee`). `Schedule` and its
tables are kept as the record of the calibration.

Everything is computed from transaction *shapes*: byte lengths and counts.
L(tx) never depends on hash values, so a shape gives exactly the integer a
validator computes for a real transaction of that shape.

Timings come from daemon/docs/evidence/resource-calibration/bench_cu.tsv
(Apple M5 Max, one core, lotusd 080ad66f2c). Model limits, stated once:
storage reads are priced from an assumed NVMe envelope, not measured cold;
the reference validator's speed is the M5 Max's divided by a stated factor;
blocks arrive every 120 seconds.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from math import isqrt, log2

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
    "loop_checkdatasig_iteration": 866176.1 / 64,  # vm/loop_64_checkdatasig_bip340
    "loop_blake3_8192_iteration": 848571.7 / 256,  # vm/loop_256_blake3_8192
    "checkdatasig_empty": 2493.8,  # vm/checkdatasig_0_empty (key parse only)
    "div_16_by_16": 474.7, "mod_16_by_16": 474.4, "mod_1024_by_16": 3576.2,
    "div_128_by_128": 930.9, "mul128wide_16": 494.3, "addcarry_16": 485.1,
    "bin2num_16": 381.4, "lessthan_16": 429.6,
    "split_8192": 573.6, "invert_8192": 556.0, "lessswap_8192": 574.3,
    "drop_8192": 432.3, "drop_32": 336.1,
    # bench_ctx.tsv: EvaluateVmWithContext on a prepared transaction.
    "ctx_baseline": 335.3,  # ctx/baseline_drop_one
    "checksig_type1": 13949.9,  # ctx/checksig_type1_out2 (PUSH32 CHECKSIG, sighash mode 0)
    "sighash_op": 532.8,  # ctx/sighash_mode0_out2 (N(0) SIGHASH DROP ONE)
    "prepare_1in_2out": 2756.8,  # ctx/prepare_1in_2out (identities, roots, field sizes)
    "prepare_1in_256out": 76884.4,
    "intro64_outputrecord": 6075.9, "intro64_utxooutput": 6166.1,
    "intro64_outputvalue": 4577.7, "intro64_txtokenbalance": 6327.6,
    "enforceoutput_out1": 532.1, "enforceoutput_out256": 1234.1,
    "success_scan_8192": 25048.3,  # 8,190 DROP bytes then ff00
    # bench_disk.tsv: DiskStateStore (MDBX), one thread, 1M coins, page cache
    # warm, heavy machine load during the run (repeat before freeze).
    "disk_update_1m": 24965.9,
    "disk_reads_per_key_1m": 7.07,
}

# The approved unit (P05, 2026-11-18): 1 cu is one tagged BLAKE3 hash of a
# two-compression message, H_ref (harness case tagged/67), and each weight is
# ceil(1.5 x the worst measured ratio to H_ref). With one measured machine the
# worst ratio is this machine's. 99.6 ns is within 0.4% of the 100 ns unit
# above, so only Ed25519 crosses its old charge.
REFERENCE_HASH_UNIT = replace(ENVELOPE, name="1 cu = one two-compression tagged BLAKE3 hash",
                              ns_per_cu=MEASURED_NS["tagged_blake3_67"])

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


DEFAULT_OP = OpCharge(1, 1, 1)  # dispatch, releasing operands, copying the result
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
        0xeb: OpCharge(2, 0, 0),  # ENFORCEOUTPUT, plus ENFORCE_PER_OUTPUT per tx output
        0x88: OpCharge(1, 0, 1),  # CAT
        0x8a: OpCharge(2, 25, 4),  # NUM2BIN
        0x8b: OpCharge(2, 17, 17),  # BIN2NUM
        0x8d: OpCharge(1, 1, 1), 0x8e: OpCharge(1, 1, 1),  # INVERT, AND
        0x8f: OpCharge(1, 1, 1), 0x90: OpCharge(1, 1, 1),  # OR, XOR
        0x91: OpCharge(1, 1, 1), 0x92: OpCharge(1, 1, 1),  # EQUAL(VERIFY)
        0x93: OpCharge(1, 1, 1),  # LESSSWAP
        0x94: OpCharge(1, 11, 1),  # RAWLEFTBITSHIFT
        0x95: OpCharge(1, 0, 1),  # SLICE
        0x96: OpCharge(1, 0, 1),  # SPLICE
        # POPCOUNT (0x97) keeps the default charge: 0.4 H_ref per KiB.
        0xb7: OpCharge(3, 16, 0),  # KECCAK256: 9.2-10.5 H_ref per KiB
        # MULMOD, MODEXP and MODINV: the operands include the limb surcharge
        # from vm_cost.modular_surcharge.
        0x83: OpCharge(3, 3, 1), 0xf9: OpCharge(3, 3, 1), 0xfa: OpCharge(3, 4, 1),
        0xa0: OpCharge(2, 7, 7),  # MUL (operand includes limb surcharge)
        0xa1: OpCharge(2, 24, 24),  # DIV
        0xa2: OpCharge(2, 24, 24),  # MOD (result bounded by the divisor)
        0xa3: OpCharge(2, 25, 25),  # MULPOW2 (not measured; numeric decode rate)
        0xb0: OpCharge(2, 9, 9), 0xb1: OpCharge(2, 9, 9),  # ADDCARRY, SUBCARRY
        0xb2: OpCharge(2, 8, 8),  # MUL128_WIDE
        0xb3: OpCharge(3, 175, 1),  # LOG (64 rounds, quadratic in limbs)
        0xb4: OpCharge(4, 34, 1),  # SQRT (base 4: 16-byte SQRT needs 5)
        0xb5: OpCharge(4, 0, 0),  # WOTS_PK (plus 2 cu per hash step)
        0xb6: OpCharge(3, 0, 0),  # TWEAK_MERKLE (plus 2 or 4 cu per step)
        0xb8: OpCharge(3, 5, 0),  # SHA256
        0xb9: OpCharge(4, 5, 0),  # HASH256
        0xba: OpCharge(2, 11, 0),  # BLAKE3
        0xbe: OpCharge(2, 14, 0),  # LEAFHASH
        0xbf: OpCharge(3, 0, 0),  # NODEHASH
        0xc2: OpCharge(4, 0, 1),  # SIGHASH: at most 4 BLAKE3 blocks
        0xc3: OpCharge(2, 11, 0),  # STATEHASH (BLAKE3 rate over the items)
        0xc7: OpCharge(515, 0, 0),  # SMT_ROOT (fixed 3 + 2 * 256 cu)
    })
    return ops


# Signature checks: one charge per check, including key parsing and, for
# CHECKSIG, the fixed signing preimage (at most four BLAKE3 blocks).
SIG_BIP340 = 210  # CHECKSIG, CHECKDATASIG profile 0 (CHECKSIGVERIFY: SIG_BIP340_VERIFY)
SIG_P256 = 720  # profile 1
SIG_ED25519_TARGET = 1_700  # profile 2, for a verifier of at most ~113 us
SIG_ED25519_AS_BUILT = 49_200  # profile 2, the BIGNUM verifier at 080ad66f2c, in 100 ns units
SIG_ED25519 = 49_400  # profile 2 as approved 2026-11-18: ceil(1.5 x 32,885 H_ref) = 49,328, rounded up
SIG_ECDSA_K1 = 210  # profile 3
# The VERIFY forms (CHECKSIGVERIFY, CHECKMULTISIGVERIFY, CHECKDATASIGVERIFY)
# push nothing and fail on a signature that does not verify, so their checks
# go to the block's batch (BIP340, Ed25519) or to parallel verification
# (ECDSA). Owner decision 2026-12-15. A price covers the costliest batch the
# charge can be checked in, a batch of one (a block or a mempool acceptance
# may hold one deferred signature); measured on the calibration machine
# (lotusd test_vm_cost_work, batch group, medians of five runs) as
# 1.5 x time / reference-hash time: BIP340 alone 207, the same as a plain
# check in the same script, so its two prices are equal; Ed25519 alone
# 40,427 (the batch equation shares its doublings even for one signature);
# ECDSA has no batch and no saving. P-256 measured 653 to 703 across its
# rows (the plain check, one per script, deferred in batches), so it is 720.
SIG_BIP340_VERIFY = SIG_BIP340
SIG_P256_VERIFY = SIG_P256
SIG_ED25519_VERIFY = 41_000
SIG_ECDSA_K1_VERIFY = SIG_ECDSA_K1
# Profiles 4, 5 and 6, ML-DSA-44, -65 and -87 (FIPS 204), have no batch: both
# forms check inline and cost the same. lotusd test_vm_cost_work mldsa,
# valid and failing signatures of the right size, one and eight per script,
# three runs, as 1.5 x time / reference-hash time: ML-DSA-44 475 to 630,
# ML-DSA-65 694 to 1,127.
SIG_MLDSA44 = 650
SIG_MLDSA65 = 1_150
SIG_MLDSA44_VERIFY = SIG_MLDSA44
SIG_MLDSA65_VERIFY = SIG_MLDSA65
# Profile 6, ML-DSA-87, the same way: rows of 924 to 1,563 outside load
# spikes over ten runs and 1,171 to 1,558 over eight more, 1.5 to 1.76
# times ML-DSA-65's time in the same runs; 2,000 is above every row.
SIG_MLDSA87 = 2_000
SIG_MLDSA87_VERIFY = SIG_MLDSA87
MERKLE_STEP = {0: 2, 1: 2, 2: 2, 3: 4}  # cu per proof step, by hash_alg
MERKLE_BASE = 3
SMT_ROOT_COST = MERKLE_BASE + 256 * MERKLE_STEP[0]  # 515 cu fixed
WOTS_PK_BASE = 4
TWEAK_MERKLE_BASE = 3
# BLS_G1_MSM (f7) and BLS_PAIRING_CHECK (f8): a fixed charge plus one per
# term or pair, the count read from the constant pushed just before the
# opcode, else the most the opcode takes (64 terms, 16 pairs). Measured on
# the calibration machine (lotusd test_vm_cost_work, bls group, 2026-12-15,
# two runs under load 10 to 20 and about 40) as 1.5 x time / reference-hash
# time, every point decoded and subgroup-checked, the slowest of distinct,
# repeated, negated and repeated-scalar terms: MSM at most 1,022 for one term,
# 2,233 for two, 3,711 for four, 14,121 for 16 and 37,764 for 64; pairing
# products at most 5,154 for one pair, 6,967 for two, 12,442 for four, 20,517
# for eight and 39,980 for 16.
BLS_MSM_BASE = 300
BLS_MSM_TERM = 1_300
BLS_MSM_MAX_TERMS = 64
BLS_PAIRING_BASE = 3_500
BLS_PAIRING_PAIR = 2_500
BLS_PAIRING_MAX_PAIRS = 16
# CHECKSHRINCS (fb) and CHECKSHRINCSVERIFY (fc), BIP 363 v0.2.0: one price
# for both forms (the VERIFY form is checked alone, a batch of one). With
# operand bounds sig L, msg m and ctx c and the constant mode just before the
# opcode: the stateless price when the mode is not the constant 1 and
# L >= 5,777, otherwise SHRINCS_STATEFUL + SHRINCS_LEVEL * D with
# D = min(255, max(0, (L - 532) // 16)) authentication-path levels; plus
# ceil(SHRINCS_MESSAGE_PER_KIB * (m + min(c, 255)) / 1024) for hashing the
# message. Calibrated by lotusd test_vm_cost_work, shrincs group.
SHRINCS_STATELESS = 8_000
SHRINCS_STATEFUL = 800
SHRINCS_LEVEL = 2
SHRINCS_MESSAGE_PER_KIB = 5
SHRINCS_SL_SIGNATURE = 5_777
SHRINCS_CTX_MAX = 255


def shrincs_charge(selector: int | None, sig: int, msg: int, ctx: int) -> int:
    """The static charge of CHECKSHRINCS / CHECKSHRINCSVERIFY from the
    signature, message and context bounds and the constant mode, if any."""
    if selector != 1 and sig >= SHRINCS_SL_SIGNATURE:
        verify = SHRINCS_STATELESS
    else:
        levels = min(255, (sig - 532) // 16 if sig >= 532 else 0)
        verify = SHRINCS_STATEFUL + SHRINCS_LEVEL * levels
    message = -(-SHRINCS_MESSAGE_PER_KIB * (msg + min(ctx, SHRINCS_CTX_MAX)) // 1024)
    return verify + message


def bls_count(op: int, selector: int | None) -> int:
    """The term or pair count that prices a BLS opcode: the constant when
    the opcode accepts it, otherwise the most it accepts."""
    cap = BLS_MSM_MAX_TERMS if op == 0xf7 else BLS_PAIRING_MAX_PAIRS
    return selector if selector is not None and 1 <= selector <= cap else cap


def bls_charge(op: int, selector: int | None) -> int:
    count = bls_count(op, selector)
    if op == 0xf7:
        return BLS_MSM_BASE + BLS_MSM_TERM * count
    return BLS_PAIRING_BASE + BLS_PAIRING_PAIR * count


INVOCATION_BASE = 6  # per invocation: scan, decode, stack setup (~337 ns); counts toward MAX_INVOCATION_COST
ENFORCE_PER_OUTPUT = 1  # ENFORCEOUTPUT template scan, per transaction output (~3 ns measured)
STRUCTURAL_BYTE = 1  # P05 structural scan, per script byte (unchanged)


def checkdatasig_charge(selector: int | None, ed25519: int = SIG_ED25519_TARGET,
                       verify: bool = False) -> int:
    """By the constant selector pushed just before CHECKDATASIG (or, with
    `verify`, CHECKDATASIGVERIFY), else the most expensive profile (P03: a
    nonconstant selector pays the maximum)."""
    if verify:
        table = {0: SIG_BIP340_VERIFY, 1: SIG_P256_VERIFY, 2: SIG_ED25519_VERIFY,
                 3: SIG_ECDSA_K1_VERIFY, 4: SIG_MLDSA44_VERIFY, 5: SIG_MLDSA65_VERIFY,
                 6: SIG_MLDSA87_VERIFY}
    else:
        table = {0: SIG_BIP340, 1: SIG_P256, 2: ed25519, 3: SIG_ECDSA_K1,
                 4: SIG_MLDSA44, 5: SIG_MLDSA65, 6: SIG_MLDSA87}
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

    for w in (16, 128, 1024):
        row(f"ADD {w}+{w}", f"add_{w}", 0x9e, (w, w), (w,))
        row(f"MUL {w}x{w}", f"mul_{w}", 0xa0, (w, w, limb_surcharge(w, w)), (2 * w,))
        row(f"LOG {w}", f"log_{w}", 0xb3, (w, limb_surcharge(w)), (16,))
        row(f"SQRT {w}", f"sqrt_{w}", 0xb4, (w, limb_surcharge(w)), (w,))
        row(f"MUL128_WIDE {w}", f"mul128wide_{w}", 0xb2, (w, w, limb_surcharge(w, w)), (w, w))
        row(f"ADDCARRY {w}", f"addcarry_{w}", 0xb0, (w, w, 16), (w, 16))
        row(f"BIN2NUM {w}", f"bin2num_{w}", 0x8b, (w,), (w,))
        row(f"LESSTHAN {w}", f"lessthan_{w}", 0xa9, (w, w), (16,))
    row("DIV 16/16", "div_16_by_16", 0xa1, (16, 16, limb_surcharge(16, 16)), (16,))
    row("MOD 16/16", "mod_16_by_16", 0xa2, (16, 16, limb_surcharge(16, 16)), (16,))
    row("DIV 128/16", "div_128_by_16", 0xa1, (128, 16, limb_surcharge(128, 16)), (128,))
    row("DIV 128/128", "div_128_by_128", 0xa1, (128, 128, limb_surcharge(128, 128)), (128,))
    row("DIV 1024/16", "div_1024_by_16", 0xa1, (1024, 16, limb_surcharge(1024, 16)), (1024,))
    row("MOD 1024/16", "mod_1024_by_16", 0xa2, (1024, 16, limb_surcharge(1024, 16)), (16,))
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
    row("SPLIT 8192", "split_8192", 0x89, (8192, 16), (8192,))
    row("INVERT 8192", "invert_8192", 0x8d, (8192,), (8192,))
    row("LESSSWAP 8192", "lessswap_8192", 0x93, (8192, 8192), (8192, 8192))
    row("DROP 8192", "drop_8192", 0x79, (8192,), ())
    sigs = [("CHECKDATASIG BIP340", "bip340_verify_vm", SIG_BIP340),
            ("CHECKDATASIG ECDSA secp256k1", "ecdsa_k1_verify_vm", SIG_ECDSA_K1),
            ("CHECKDATASIG ECDSA P-256", "p256_verify_vm", SIG_P256),
            ("CHECKDATASIG Ed25519 (approved)", "ed25519_verify_vm", SIG_ED25519)]
    for name, key, cu in sigs:
        rows.append((name, need(key), cu, cu >= need(key)))
    rows.append(("CHECKDATASIG BIP340, empty signature", need("checkdatasig_empty"), SIG_BIP340,
                 SIG_BIP340 >= need("checkdatasig_empty")))
    # Under a prepared transaction context (bench_ctx.tsv).
    cb = m["ctx_baseline"]
    ctx_need = lambda key, reps=1: env.weight((m[key] - cb) / reps)  # noqa: E731
    push32 = DEFAULT_OP.charge((), (32,))
    rows.append(("CHECKSIG bare key with signing preimage", ctx_need("checksig_type1"), push32 + SIG_BIP340,
                 push32 + SIG_BIP340 >= ctx_need("checksig_type1")))
    sighash = DEFAULT_OP.charge((), (16,)) + ops[0xc2].charge((), (32,))
    rows.append(("N(0) SIGHASH", ctx_need("sighash_op"), sighash, sighash >= ctx_need("sighash_op")))
    intro = DEFAULT_OP.charge((), (16,)) + DEFAULT_OP.charge((), (900,)) + DEFAULT_OP.charge()
    for key in ("intro64_outputrecord", "intro64_utxooutput", "intro64_outputvalue", "intro64_txtokenbalance"):
        rows.append((f"{key[8:].upper()} (with its push and DROP)", ctx_need(key, 64), intro,
                     intro >= ctx_need(key, 64)))
    per_out = env.weight((m["enforceoutput_out256"] - m["enforceoutput_out1"]) / 255)
    rows.append(("ENFORCEOUTPUT, per transaction output", per_out, ENFORCE_PER_OUTPUT, ENFORCE_PER_OUTPUT >= per_out))
    scan = env.weight((m["success_scan_8192"] - cb) / 8190)
    rows.append(("OP_SUCCESS scan, per script byte", scan, STRUCTURAL_BYTE, STRUCTURAL_BYTE >= scan))
    # Loops: each iteration pays its body plus the index push.
    index = DEFAULT_OP.charge((), (16,))
    loops = [("loop iteration, DROP", "loop_iteration_drop", index + 1),
             ("loop iteration, DUP ADD DROP", "loop_iteration_dup_add_drop",
              index + DEFAULT_OP.charge((), (16,)) + ops[0x9e].charge((16, 16), (16,)) + 1),
             ("loop iteration, CHECKDATASIG BIP340", "loop_checkdatasig_iteration",
              index + 1 + DEFAULT_OP.charge((), (1024,)) + DEFAULT_OP.charge((), (16,)) + SIG_BIP340 + 1),
             ("loop iteration, BLAKE3 of 8 KiB", "loop_blake3_8192_iteration",
              index + 1 + DEFAULT_OP.charge((), (8192,)) + ops[0xba].charge((8192,), (32,)) + 1)]
    for name, key, cu in loops:
        rows.append((name, env.weight(m[key]), cu, cu >= env.weight(m[key])))
    # Per-transaction preparation (identities, roots) against the outer hash charges.
    for name, key, tx in (("transaction preparation, 1-in/2-out", "prepare_1in_2out", payment()),
                          ("transaction preparation, 1-in/256-out", "prepare_1in_256out", payment(1, 256))):
        cu = outer_hash_charge(tx)
        rows.append((name, env.weight(m[key]), cu, cu >= env.weight(m[key])))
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
    vm_ns: float | None = None  # measured M5 time of the invocation; None: at the schedule's rate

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
        # P02 Coin: outpoint, Bytes(Output), height, parent MTP, coinbase flag,
        # then the 17-byte version and lifespan suffix every Coin carries.
        return 32 + 4 + cs(self.length) + self.length + 8 + 8 + 1 + 1 + 8 + 8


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


# Bare-key spend: script PUSH32(key) CHECKSIG, one 64-byte signature. This is
# not an address type; addresses.md type 1 is the keyhash program below. The
# calibration tables keep the bare key, the shape that was measured
# (bench ctx/checksig_type1_out2).
BARE_KEY_SCRIPT = 34


def bare_key_invocation(ops: dict[int, OpCharge] | None = None) -> int:
    ops = recommended_opcodes() if ops is None else ops
    push = DEFAULT_OP.charge((), (32,))
    return STRUCTURAL_BYTE * BARE_KEY_SCRIPT + push + SIG_BIP340


def bare_key_spend(coin: OutputShape = NATIVE, invocation: int | None = None) -> InputShape:
    inv = bare_key_invocation() if invocation is None else invocation
    return InputShape(1, (WitnessShape(BARE_KEY_SCRIPT, 0, (64,), inv, MEASURED_NS["checksig_type1"]),), coin)


# Test-only alias: tools/lotus-compiler/test/fees.test.mjs still reads it.
# It is the bare key, not address type 1; do not use it in new code.
type1_invocation = bare_key_invocation


# Address type 1 (addresses.md): DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG,
# arguments [signature, x-only key]. The standard payment.
KEYHASH_SCRIPT = 37


def keyhash_invocation(ops: dict[int, OpCharge] | None = None) -> int:
    """Size-pass charge: the key and keyhash are 32 bytes, the signature 64."""
    ops = recommended_opcodes() if ops is None else ops
    op = lambda code: ops.get(code, DEFAULT_OP)  # noqa: E731
    dup = op(0x7a).charge((32,), (32, 32))
    blake3 = op(0xba).charge((32,), (32,))
    push = DEFAULT_OP.charge((), (32,))
    equalverify = op(0x92).charge((32, 32), ())
    return STRUCTURAL_BYTE * KEYHASH_SCRIPT + dup + blake3 + push + equalverify + SIG_BIP340


def keyhash_spend(coin: OutputShape = NATIVE, invocation: int | None = None) -> InputShape:
    inv = keyhash_invocation() if invocation is None else invocation
    return InputShape(1, (WitnessShape(KEYHASH_SCRIPT, 0, (64, 32), inv),), coin)


SPENDS = {"bare-key": bare_key_spend, "keyhash": keyhash_spend}


def payment(inputs: int = 1, outputs: int = 2, name: str | None = None,
            template: str = "bare-key") -> TxShape:
    """A payment from `template` spends; "keyhash" is the type-1 address."""
    spend = SPENDS[template]
    suffix = "" if template == "bare-key" else f" ({template})"
    return TxShape(name or f"{inputs}-in/{outputs}-out payment{suffix}",
                   tuple(spend() for _ in range(inputs)), (NATIVE,) * outputs)


def coinbase(outputs: int = 1, data: int = 0) -> TxShape:
    return TxShape(f"coinbase, {outputs} output(s)", (InputShape(2, coinbase_data=data),),
                   (NATIVE,) * outputs)


def token_transfer() -> TxShape:
    return TxShape("token transfer (1 token + 1 fee in, 2 token + 1 change out)",
                   (bare_key_spend(TOKEN), bare_key_spend()), (TOKEN, TOKEN, NATIVE))


def covenant_spend() -> TxShape:
    """A two-level covenant: 300-byte script, 4 siblings, 3 arguments,
    a few hashes, introspection and one signature: about 2,000 cu of VM."""
    inv = STRUCTURAL_BYTE * 300 + SIG_BIP340 + 1_500
    w = WitnessShape(300, 4, (64, 32, 80), inv)
    state = OutputShape(state=True, branches=2, path_entries=(1, 2))
    return TxShape("covenant spend (state coin, 2 branches)",
                   (InputShape(1, (w,), state), bare_key_spend()), (state, NATIVE))


def cpu_dense_spend() -> TxShape:
    """The most CPU per byte a small transaction can buy: one 27-byte script
    running 256 CHECKDATASIG (BIP340) on reused arguments in a loop."""
    body = 1 + 2 + 2 + SIG_BIP340 + 1 + 1  # DROP 3DUP ZERO CHECKDATASIG VERIFY, loop control
    inv = STRUCTURAL_BYTE * 27 + 2 + 256 * body + 4
    ns = MEASURED_NS["vm_baseline"] + 256 * MEASURED_NS["loop_checkdatasig_iteration"]
    w = WitnessShape(27, 0, (64, 32, 32), inv, ns)
    return TxShape("CPU-dense spend (256 signature checks)", (InputShape(1, (w,), NATIVE),), (NATIVE,))


# MAX_INVOCATION_COST, per invocation: the value lotusd enforces on its launch
# networks (P05, "How lotusd applies the schedule"). The calibration first
# suggested 2^22 = 4,194,304 cu; that was not adopted. The constant is still an
# open parameter of P05.
INVOCATION_CAP = 1_000_000


def max_transaction(invocation_cap: int) -> TxShape:
    """The largest transaction P05's framing caps allow: 256 spends, each with
    4 witnesses (one per branch, MAX_OUTPUT_BRANCHES) of an 8,192-byte script,
    64 siblings and 64 arguments of 8,192 bytes, each invocation at the cap;
    0 outputs is invalid, so one."""
    w = WitnessShape(8192, 64, (8192,) * 64, invocation_cap)
    # The largest output, 227 bytes: token, state, 4 branches and 6 distinct
    # sorted paths, one of 4 indices, four of 3 and one of 2.
    big = OutputShape(token=True, state=True, branches=4, path_entries=(4, 3, 3, 3, 3, 2))
    return TxShape("maximum framing", tuple(InputShape(1, (w,) * 4, big) for _ in range(256)),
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
    wire_byte: int = 1  # cu per wire byte in the calibration note; the launch rule charges WIRE_BYTE
    # Whether a block is charged C_envelope, and whether its coinbase pays the
    # byte fee K for the header, the coinbase and the frame prefixes. Both
    # were in the calibration note; the approved launch rule has neither.
    envelope: bool = True
    miner_byte_fee: bool = True
    key_cpu_extra: int = 0  # added to each state key's CPU charge (as-built serial pricing)

    def h(self, n: int) -> int:
        return self.hash_block * ((n + 64 + 63) // 64)

    def state_key(self, coin_len: int) -> int:
        cpu = self.h(36) + self.h(33 + cs(coin_len) + coin_len) + self.key_levels * self.h(67)
        return cpu + self.key_cpu_extra + self.key_read


RECOMMENDED = Schedule("mainnet candidate (this note)")
RAM_UTXO = replace(RECOMMENDED, name="UTXO set in RAM (no storage reads)", coin_read=0, key_read=0)
SLOW_STORAGE = replace(RECOMMENDED, name="slow storage (4x the reads)", coin_read=256, key_read=256)


def linear_cost(tx: TxShape, s: Schedule = RECOMMENDED) -> int:
    """L(tx) under the calibration note's recipe: calibrated weights,
    block-granular hashing, priced storage reads, and a linear asset model.
    The record of the calibration; the rule is `launch_linear_cost`."""
    total = s.wire_byte * tx.wire + tx.invocation + 2 * s.h(112)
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


# The launch rule (owner decision 2026-12-11), the whole of it: L(tx) is 2 cu
# for each wire byte, the coinbase's included, plus the static charge of the
# scripts the transaction reveals. Nothing else is charged: no hashes, coin
# reads, coin bytes or state keys, so L(tx) is read from the transaction alone.
# A block has no envelope cost and its miner pays no byte fee K (owner decision
# 2026-12-05). The schedules above are the calibration note's record.
WIRE_BYTE = 2


def launch_linear_cost(tx: TxShape) -> int:
    total = WIRE_BYTE * tx.wire + tx.invocation
    if total > U64:
        raise ValueError("transaction linear cost exceeds u64")
    return total


def _linear(tx: TxShape, s: "Schedule | None") -> int:
    """L(tx) under calibration schedule `s`, or under the launch rule for None."""
    return launch_linear_cost(tx) if s is None else linear_cost(tx, s)


def outer_hash_charge(tx: TxShape, s: "Schedule | None" = None) -> int:
    """The hashing part of L(tx) outside the state tree and the VM: the
    transaction's identities, input and output hashes and its trees. This is
    the work PreparedVmTransaction does once per transaction."""
    s = RECOMMENDED if s is None else s
    total = 2 * s.h(112)
    for inp in tx.inputs:
        total += s.h(inp.core) + s.h(inp.full)
        for w in inp.witnesses:
            total += s.h(1 + cs(w.script) + w.script) + w.siblings * s.h(65)
        if inp.kind == 1:
            out = inp.coin
            total += s.h(cs(out.length) + out.length) + s.h(inp.core + cs(out.length) + out.length)
    trees = 4 if tx.inputs[0].kind == 2 else 6
    total += (trees * max(len(tx.inputs), 1) + 2 * max(len(tx.outputs), 1)) * s.h(66)
    return total + sum(s.h(cs(o.length) + o.length) for o in tx.outputs)


def envelope_cost(tx_count: int, frame_bytes: int, s: Schedule = RECOMMENDED) -> int:
    """C_envelope: header and count bytes, frame prefixes, per-transaction
    order/duplicate check, the transaction tree (2N-1 nodes and a count
    wrapper), the state root and the three header hashes."""
    if tx_count < 1:
        raise ValueError("a block has a coinbase")
    if not s.envelope:
        return 0
    total = s.wire_byte * (134 + 4 + frame_bytes) + s.envelope_tx * tx_count
    total += (2 * tx_count - 1) * s.h(65) + s.h(37)
    total += sum(s.h(n) for n in (130, 116, 50, 64))
    return total


def miner_byte_fee(coinbase_wire: int, frame_bytes: int, fee_per_kb: int,
                   s: Schedule = RECOMMENDED) -> int:
    """K: the byte fee the coinbase pays for the header, count, coinbase and
    frame-prefix bytes. Zero under a schedule without it."""
    if not s.miner_byte_fee:
        return 0
    return byte_fee(coinbase_wire + 134 + 4 + frame_bytes, fee_per_kb)


# --------------------------------------------------------------------------
# 4. Burn floor parameters, EMA and the block requirement
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Burn:
    name: str
    w: int = 10
    e_min: int = 1 << 34
    e0: int = 1 << 34
    s_lin: int = 32
    s_quad: int = 32

    def tx_cost(self, linear: int) -> int:
        """A transaction's cost is its linear cost; no size surcharge."""
        if not 0 <= linear <= U64:
            raise ValueError("L out of range")
        return linear

    def required(self, block_cost: int, ema: int) -> int:
        return ((block_cost * max(ema, self.e_min)) >> self.s_lin) + ((block_cost * block_cost) >> self.s_quad)

    def next_ema(self, ema: int, block_cost: int) -> int:
        e = ema - (ema >> self.w) + (block_cost >> self.w)
        if e > U64:
            raise ValueError("EMA exceeds u64")
        return e


REC_100K = Burn("recommended")
APPROVED_BURN = REC_100K  # w 10, E_0 = E_min = 2^34, S_linear = S_quad = 32 (approved)
REC_1K = Burn("case C: E_min 2^28 for the 1,000 atoms/kB floor", e_min=1 << 28, e0=1 << 28)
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

    launch: int = 10_013_580_322_265 + 2_400_000 * ATOMS_PER_XPI  # first bootstrap payment + T_g
    year4: int = 7_792_368 * ATOMS_PER_XPI + 2_400_000 * ATOMS_PER_XPI  # B at end of year 4 + T_g
    tail: int = 2_400_000 * ATOMS_PER_XPI  # T_g, the tail at steady work, after the bootstrap
    reserve: int = 42_000_000_000_000 * ATOMS_PER_XPI  # R_0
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
                  s: "Schedule | None" = RECOMMENDED, cb: TxShape | None = None) -> BlockOutcome:
    """One block of payments at `tps`. With ema=None the EMA is at its steady
    state for that load (E = C_block). `s` is a calibration schedule, or None
    for the launch rule, which has no envelope and no miner byte fee."""
    tx = payment() if tx is None else tx
    cb = coinbase(4) if cb is None else cb
    n = int(round(tps * BLOCK_SECONDS))
    c_tx = burn.tx_cost(_linear(tx, s))
    frames = cs(cb.wire) + n * cs(tx.wire)
    envelope = 0 if s is None else envelope_cost(n + 1, frames, s)
    cost = envelope + burn.tx_cost(_linear(cb, s)) + n * c_tx
    e = cost if ema is None else ema
    r = burn.required(cost, e)
    fee = byte_fee(tx.wire, fee_per_kb)
    g = n * fee
    burned = g - g // 2
    k = 0 if s is None else miner_byte_fee(cb.wire, frames, fee_per_kb, s)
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


# With no tail floor or cap (P06), nothing bounds what can ever be burned, so
# liveness (G3) is stated against the current tail and the recent, decayed
# burn (resource pricing research note, section 2).
from .calibration import RECOMMENDED as _ISSUANCE_A  # noqa: E402

EMA_HORIZON_BLOCKS = 1 << 32
POW_LIMIT_WORK = 1 << 32  # work per block at the placeholder POW_LIMIT 2^224 - 1
# Formula version 2 pays T_g at steady work of any size, POW_LIMIT included, and has no
# smallest tail: the tail is T_g * sqrt(W / A), and it falls while work is below its average.
STEADY_TAIL = _ISSUANCE_A.profile().genesis_tail
# The reference fall for G3: work at one millionth of its two-year average pays T_g / 1,000.
DEPRESSED_TAIL = STEADY_TAIL // 1_000


def ema_reachable_bound(burn: Burn, budget: int, blocks: int = EMA_HORIZON_BLOCKS) -> int:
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


def ema_bound_from_decayed_burn(burn: Burn, decayed: int) -> int:
    """Upper bound on E given the decayed burn D = sum((1 - 2^-w)^age P_k).

    As in `ema_reachable_bound`, E_n <= E_0 + a sum(d_k C_k) + 2^w, and by
    Cauchy-Schwarz with sum d_k <= 1/a and C_k^2 <= 2^s_quad (P_k + 1),
    a sum(d_k C_k) <= sqrt(2^(s_quad - w) (D + 2^w)). No issuance cap is used."""
    if burn.s_quad < burn.w:
        raise ValueError("bound assumes s_quad >= w")
    return burn.e0 + isqrt((decayed + (1 << burn.w)) << (burn.s_quad - burn.w)) + 1 + (1 << burn.w)


def g3_threshold(burn: Burn, tail: int, block_cost: int, k: int) -> int:
    """D*(T): the decayed burn below which a coinbase-only block of cost
    `block_cost` can pay K plus its floor from the tail T alone:
    D* = ((T - K - (C^2 >> s_quad)) 2^s_linear / C - E_0 - 2^w)^2 2^(w - s_quad).
    Returns 0 if even a quiet chain cannot afford it."""
    spare = tail - k - ((block_cost * block_cost) >> burn.s_quad)
    if spare <= 0:
        return 0
    e_star = (spare << burn.s_lin) // block_cost - burn.e0 - (1 << burn.w)
    if e_star <= 0:
        return 0
    return (e_star * e_star) >> (burn.s_quad - burn.w)


def coinbase_only_block(burn: Burn, fee_per_kb: int = 100_000, cb: TxShape | None = None,
                        s: "Schedule | None" = None) -> tuple[int, int]:
    """(C_block, K) for a block holding only a coinbase: under the launch rule
    by default, or under calibration schedule `s`."""
    cb = coinbase(4) if cb is None else cb
    if s is None:
        return burn.tx_cost(launch_linear_cost(cb)), 0
    cost = envelope_cost(1, cs(cb.wire), s) + burn.tx_cost(linear_cost(cb, s))
    return cost, miner_byte_fee(cb.wire, cs(cb.wire), fee_per_kb, s)


def liveness(burn: Burn, tail: int = DEPRESSED_TAIL, decayed_burn: int = 0,
             fee_per_kb: int = 100_000, cb: TxShape | None = None,
             s: "Schedule | None" = None, issuance: Issuance = SET_A) -> dict[str, int | bool]:
    """G3 relative to the tail (P05): a coinbase-only block stays affordable
    from tail T at every EMA consistent with decayed burn D, and D*(T)."""
    cost, k = coinbase_only_block(burn, fee_per_kb, cb, s)
    e_max = ema_bound_from_decayed_burn(burn, decayed_burn)
    r = burn.required(cost, e_max)
    payout = tail - max(k, r)
    outputs = len((coinbase(4) if cb is None else cb).outputs)
    return {"coinbase_block_cost": cost, "e_max": e_max, "required": r, "k": k,
            "threshold": g3_threshold(burn, tail, cost, k),
            "payout": payout, "ok": payout >= outputs * issuance.dust}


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
        "ema_reachable_bits": max(burn.e0, c_max - 1).bit_length(),  # E <= max(E_0, C)
    }



# --------------------------------------------------------------------------
# 7. Resource use: the design load and the worst block per resource
# --------------------------------------------------------------------------
#
# A cu is one scalar, but a validator spends four separate budgets: CPU on 8
# cores, the state tree's path updates (one thread in the code as built),
# bandwidth and storage reads. The functions below give each transaction
# shape's use of each budget in M5 Max time, so that a block of any cost can
# be turned into reference-validator seconds per budget.

_PER_DOUBLING = (MEASURED_NS["state_update_4m"] - MEASURED_NS["state_update_1m"]) / 2
KEY_NS_MEMORY = MEASURED_NS["state_update_4m"] + 5 * _PER_DOUBLING  # in-memory tree, 2^27 keys (extrapolated)
KEY_NS_DISK = MEASURED_NS["disk_update_1m"]  # DiskStateStore as built, 1M coins (a lower bound at 10^8)
# Measured ns per scheduled cu of transaction preparation (the larger of the two shapes).
HASH_NS_PER_CU = max(MEASURED_NS["prepare_1in_2out"] / outer_hash_charge(payment()),
                     MEASURED_NS["prepare_1in_256out"] / outer_hash_charge(payment(1, 256)))


def key_count(tx: TxShape) -> int:
    spends = sum(1 for i in tx.inputs if i.kind == 1)
    return spends + sum(1 for o in tx.outputs if not o.burn)


@dataclass(frozen=True)
class Use:
    """One transaction's use of each budget (M5 Max nanoseconds, bytes, reads)."""

    cpu_ns: float  # VM and preparation hashing: spreads over cores
    tree_ns: float  # state-tree path updates
    bytes: int
    reads: int


def resource_use(tx: TxShape, key_ns: float = KEY_NS_MEMORY, uncached_levels: int = 0,
                 env: "Envelope | None" = None) -> Use:
    """Reads count one per resolved coin and one per state key (the leaf),
    plus one per uncached tree level per key: the recommended 64 cu per read
    assumes every branch node of the tree is in RAM."""
    env = ENVELOPE if env is None else env
    vm = 0.0
    for inp in tx.inputs:
        for w in inp.witnesses:
            vm += w.vm_ns if w.vm_ns is not None else w.invocation * env.ns_per_cu * env.margin_den / env.margin_num
    keys = key_count(tx)
    spends = sum(1 for i in tx.inputs if i.kind == 1)
    return Use(vm + HASH_NS_PER_CU * outer_hash_charge(tx), keys * key_ns, tx.wire,
               spends + keys * (1 + uncached_levels))


def block_seconds(use: Use, count: float, parallel_tree: bool = True,
                  env: "Envelope | None" = None) -> dict[str, float]:
    """Reference-validator seconds per budget for `count` copies of `use`."""
    env = ENVELOPE if env is None else env
    slow = env.ref_core_slowdown
    cpu = count * use.cpu_ns * slow / env.ref_cores / 1e9
    tree = count * use.tree_ns * slow / (env.ref_cores if parallel_tree else 1) / 1e9
    return {"cpu": cpu + (tree if parallel_tree else 0.0), "tree": 0.0 if parallel_tree else tree,
            "bandwidth": count * use.bytes / env.ref_bytes_per_second,
            "reads": count * use.reads / env.ref_reads_per_second}


def design_check(tps: float = DESIGN_TPS, parallel_tree: bool = True, key_ns: float = KEY_NS_MEMORY,
                 uncached_levels: int = 0) -> dict[str, float]:
    """Share of each budget a block of payments at `tps` uses (1.0 = 120 s)."""
    secs = block_seconds(resource_use(payment(), key_ns, uncached_levels), tps * BLOCK_SECONDS, parallel_tree)
    return {k: v / BLOCK_SECONDS for k, v in secs.items()}


def max_tps(parallel_tree: bool = True, key_ns: float = KEY_NS_MEMORY, uncached_levels: int = 0) -> float:
    """The payment load at which the busiest budget is exactly full."""
    worst = max(design_check(1, parallel_tree, key_ns, uncached_levels).values())
    return 1 / worst


# Attack shapes: each puts as much of its cost as possible on one budget.

def sig_dense(sig_cu: int, sig_vm_ns: float, iterations: int, witnesses: int = 1,
              outputs: int = 0, key: int = 32) -> TxShape:
    """One spend whose witnesses each loop `iterations` signature checks on
    reused arguments (DROP 3DUP N(sel) CHECKDATASIG VERIFY)."""
    index = DEFAULT_OP.charge((), (16,))
    body = index + 1 + DEFAULT_OP.charge((128,), (128,)) + DEFAULT_OP.charge((), (16,)) + sig_cu + 1
    inv = STRUCTURAL_BYTE * 27 + 2 + iterations * body + 4
    per = sig_vm_ns - MEASURED_NS["vm_baseline"] + (MEASURED_NS["loop_checkdatasig_iteration"]
                                                   - MEASURED_NS["bip340_verify_vm"] + MEASURED_NS["vm_baseline"])
    w = WitnessShape(27, 0, (64, 32, key), inv, MEASURED_NS["vm_baseline"] + iterations * per)
    return TxShape("signature loop", (InputShape(1, (w,) * witnesses, NATIVE),), (NATIVE,) * outputs)


def hash_dense(iterations: int, outputs: int = 0) -> TxShape:
    ops = recommended_opcodes()
    body = DEFAULT_OP.charge((), (16,)) + 1 + DEFAULT_OP.charge((8192,), (8192,)) + ops[0xba].charge((8192,), (32,)) + 1
    inv = STRUCTURAL_BYTE * 8 + 2 + iterations * body + 4
    ns = MEASURED_NS["vm_baseline"] + iterations * MEASURED_NS["loop_blake3_8192_iteration"]
    w = WitnessShape(8, 0, (8192,), inv, ns)
    return TxShape("BLAKE3 loop", (InputShape(1, (w,), NATIVE),), (NATIVE,) * outputs)


def log_dense(iterations: int, outputs: int = 0) -> TxShape:
    ops = recommended_opcodes()
    body = (DEFAULT_OP.charge((), (16,)) + 1 + DEFAULT_OP.charge((1024,), (1024,))
            + ops[0xb3].charge((1024, limb_surcharge(1024)), (16,)) + 1)
    inv = STRUCTURAL_BYTE * 8 + 2 + iterations * body + 4
    ns = MEASURED_NS["vm_baseline"] + iterations * (MEASURED_NS["log_1024"] - MEASURED_NS["vm_baseline"])
    w = WitnessShape(8, 0, (1024,), inv, ns)
    return TxShape("LOG loop", (InputShape(1, (w,), NATIVE),), (NATIVE,) * outputs)


def byte_dense(arguments: int, witnesses: int = 1, outputs: int = 0) -> TxShape:
    """One spend carrying `arguments` 8,192-byte arguments per witness that
    the script drops two at a time."""
    script = arguments // 2 + 2
    inv = STRUCTURAL_BYTE * script + (arguments // 2) * DEFAULT_OP.charge((8192, 8192), ()) + 2
    ns = MEASURED_NS["vm_baseline"] + arguments * (MEASURED_NS["drop_8192"] - MEASURED_NS["drop_32"])
    w = WitnessShape(script, 0, (8192,) * arguments, inv, ns)
    return TxShape("argument bytes", (InputShape(1, (w,) * witnesses, NATIVE),), (NATIVE,) * outputs)


def attack_shapes(ed25519: int = SIG_ED25519, ed25519_ns: float | None = None):
    """(budget, label, shape) candidates; worst_per_cu picks the best of each."""
    m = MEASURED_NS
    sigs = [("BIP340", SIG_BIP340, m["bip340_verify_vm"], 32), ("ECDSA secp256k1", SIG_ECDSA_K1, m["ecdsa_k1_verify_vm"], 33),
            ("P-256", SIG_P256, m["p256_verify_vm"], 33),
            ("Ed25519", ed25519, m["ed25519_verify_vm"] if ed25519_ns is None else ed25519_ns, 32)]
    out = []
    for label, cu, ns, key in sigs:
        for k in (1, 2, 4, 7, 10, 14, 20, 28, 40, 60, 80, 128, 256):
            for wit in (1, 2, 4):
                for o in (0, 1):
                    out.append(("cpu", f"{label} loop, {k} checks x {wit} witness(es), {o} outputs",
                                sig_dense(cu, ns, k, wit, o, key)))
    for k in (1, 4, 16, 64, 128, 256):
        out.append(("cpu", f"BLAKE3 8 KiB loop, {k}", hash_dense(k)))
        out.append(("cpu", f"LOG 1 KiB loop, {k}", log_dense(k)))
    for a in (1, 2, 4, 8, 16, 32, 64):
        for wit in (1, 2, 4, 16):
            out.append(("bandwidth", f"{a} x 8 KiB arguments x {wit} witness(es)", byte_dense(a, wit)))
    for n in (1, 2, 16, 64, 256):
        out.append(("tree", f"1 input, {n} outputs", payment(1, n)))
        out.append(("reads", f"{n} inputs, 0 outputs", payment(n, 0)))
        out.append(("reads", f"1 input, {n} outputs", payment(1, n)))
    return out


def worst_per_cu(burn: "Burn | None" = None, parallel_tree: bool = True, key_ns: float = KEY_NS_MEMORY,
                 uncached_levels: int = 0, s: "Schedule | None" = None, shapes=None):
    """For each budget, the shape with the most reference seconds per cu of
    C_tx: {budget: (seconds per cu, label, C_tx)}."""
    burn = REC_100K if burn is None else burn
    s = RECOMMENDED if s is None else s
    best: dict[str, tuple[float, str, int]] = {}
    for budget, label, tx in (attack_shapes() if shapes is None else shapes):
        c = burn.tx_cost(linear_cost(tx, s))
        secs = block_seconds(resource_use(tx, key_ns, uncached_levels), 1, parallel_tree)
        for b, v in secs.items():
            if v / c > best.get(b, (0.0, "", 0))[0]:
                best[b] = (v / c, label, c)
    return best


def worst_block_seconds(block_cost: int, **kw) -> dict[str, tuple[float, str]]:
    return {b: (block_cost * v, label) for b, (v, label, _) in worst_per_cu(**kw).items()}


# Options for the single-resource margin (H2): each changes one lever and is
# judged by the fee at the design load and the worst block a launch subsidy buys.

@dataclass(frozen=True)
class MarginOption:
    name: str
    burn: "Burn"
    schedule: "Schedule"
    byte_cap: int | None = None  # bytes per block, if a separate byte budget is added


def margin_options() -> tuple[MarginOption, ...]:
    e34, e35 = (replace(REC_100K, e_min=1 << e, e0=1 << e) for e in (34, 35))
    return (
        MarginOption("as recommended: 1 cu per byte, (32, 32), E_min 2^34", REC_100K, RECOMMENDED),
        MarginOption("byte margin 2, E_min 2^34", e34, replace(RECOMMENDED, wire_byte=2)),
        MarginOption("byte margin 2, E_min 2^35", e35, replace(RECOMMENDED, wire_byte=2)),
        MarginOption("byte margin 3, E_min 2^35", e35, replace(RECOMMENDED, wire_byte=3)),
        MarginOption("shifts (31, 31), E_min 2^33", replace(REC_100K, s_lin=31, s_quad=31, e_min=1 << 33, e0=1 << 33), RECOMMENDED),
        MarginOption("shifts (30, 30), E_min 2^32", replace(REC_100K, s_lin=30, s_quad=30, e_min=1 << 32, e0=1 << 32), RECOMMENDED),
        MarginOption("separate byte budget, 4.8 GB per block", REC_100K, RECOMMENDED,
                     ENVELOPE.ref_bytes_per_second * BLOCK_SECONDS),
    )


def margin_row(o: MarginOption, subsidy: int | None = None) -> dict[str, float]:
    subsidy = SET_A.launch if subsidy is None else subsidy
    design = block_outcome(DESIGN_TPS, o.burn, 100_000, SET_A.tail, s=o.schedule)
    c = max_block_for_budget(o.burn, subsidy)
    worst = worst_block_seconds(c, burn=o.burn, s=o.schedule)
    bw = worst["bandwidth"][0]
    if o.byte_cap is not None:
        bw = min(bw, o.byte_cap / ENVELOPE.ref_bytes_per_second)
    return {"payment_c": o.burn.tx_cost(linear_cost(payment(), o.schedule)), "design_c": design.block_cost,
            "e_min": o.burn.e_min, "fee_design": design.fee_needed, "min_fee": design.min_fee,
            "launch_block_c": c, "launch_multiple": c / design.block_cost,
            "cpu_s": worst["cpu"][0], "bandwidth_s": bw, "reads_s": worst["reads"][0]}


# The as-built option: price what the code at 080ad66f2c can do today.

def as_built_schedule(key_ns: float = KEY_NS_DISK) -> "Schedule":
    """State keys priced as serial work: one thread holds the whole block, so
    each key's CPU charge covers margin x key_ns x ref_cores."""
    env = ENVELOPE
    serial = env.weight(key_ns * env.ref_cores)
    return replace(RECOMMENDED, name="as built (serial tree)", key_cpu_extra=serial - (RECOMMENDED.state_key(99) - RECOMMENDED.key_read))


def as_built_option(key_ns: float = KEY_NS_DISK) -> dict[str, float]:
    s = as_built_schedule(key_ns)
    tps = max_tps(parallel_tree=False, key_ns=key_ns)
    design = block_outcome(tps, REC_100K, 100_000, 0, ema=0, s=s).block_cost
    e = 1 << (6 * design // 5 - 1).bit_length()
    burn = replace(REC_100K, name="as built", e_min=e, e0=e)
    o = block_outcome(tps, burn, 100_000, SET_A.tail, s=s)
    c = max_block_for_budget(burn, SET_A.launch)
    return {"key_ns": key_ns, "payment_l": linear_cost(payment(), s), "design_tps": tps, "design_c": design,
            "e_min": e, "fee_design": o.fee_needed, "launch_multiple": c / design,
            "launch_tree_s": c / design * BLOCK_SECONDS}


def key_charge_headroom(env: "Envelope | None" = None) -> dict[str, float]:
    """Keys at which the fixed 27-level CPU charge stops covering margin x the
    measured in-memory update (growing ~_PER_DOUBLING per doubling), and at
    which it stops covering the unmargined time."""
    env = ENVELOPE if env is None else env
    cpu = RECOMMENDED.state_key(99) - RECOMMENDED.key_read
    budget_margin = cpu * env.ns_per_cu * env.margin_den / env.margin_num
    budget_plain = cpu * env.ns_per_cu
    base_keys, base_ns = 1 << 22, MEASURED_NS["state_update_4m"]
    return {"cpu_cu": cpu, "keys_margin": base_keys * 2 ** ((budget_margin - base_ns) / _PER_DOUBLING),
            "keys_plain": base_keys * 2 ** ((budget_plain - base_ns) / _PER_DOUBLING)}

# --------------------------------------------------------------------------
# 8. Report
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
        rows.append((t.name, t.wire, lin, burn.tx_cost(lin)))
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


def cpu_saturation(burn: Burn, fee_per_kb: int) -> dict[str, float]:
    """A day of blocks that each fill the reference validator's CPU for 120 s
    with the most CPU per cu found (worst_per_cu), starting from a quiet
    chain. R includes both terms; the EMA follows the attack."""
    _, label, c_tx = worst_per_cu(burn)["cpu"]
    tx = next(t for b, l, t in attack_shapes() if b == "cpu" and l == label)
    per_tx = block_seconds(resource_use(tx), 1)["cpu"]
    n = int(BLOCK_SECONDS / per_tx)
    c = envelope_cost(n + 1, n * cs(tx.wire)) + n * c_tx
    e = max(burn.e0, block_cost_at(1, burn))
    for _ in range(20 * BLOCKS_PER_DAY):
        e = burn.next_ema(e, block_cost_at(1, burn))
    first, burned = burn.required(c, e), 0
    for _ in range(BLOCKS_PER_DAY):
        burned += burn.required(c, e)
        e = burn.next_ema(e, c)
    fee_min = byte_fee(tx.wire, fee_per_kb)
    return {"shape": label, "wire": tx.wire, "C_tx": c_tx, "txs_per_block": n, "block_cost": c,
            "burn_first_block": first, "burn_per_day": burned, "fee_min": fee_min,
            "fee_needed_first": max(fee_min, -(-2 * first // n)), "byte_fees_per_day": fee_min * n * BLOCKS_PER_DAY}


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


def w_rows(ws=(8, 10, 12)):
    rows = []
    for w in ws:
        b = replace(REC_100K, w=w)
        a = attack_day(b)
        cost, k = coinbase_only_block(b)
        rows.append((w, (1 << w) * BLOCK_SECONDS / 3600, a["e_end"], a["burned_per_day"],
                     g3_threshold(b, DEPRESSED_TAIL, cost, k), crossing_hours(b, 2), crossing_hours(b, 4)))
    return rows


def crossing_hours(burn: Burn, multiple: int) -> float:
    """Hours of blocks at `multiple` x the design load, from a quiet chain,
    before E rises above E_min and the linear term starts to follow load."""
    quiet = block_cost_at(1, burn)
    att = multiple * block_cost_at(DESIGN_TPS, burn)
    e = max(burn.e0, quiet)
    for _ in range(20 * BLOCKS_PER_DAY):
        e = burn.next_ema(e, quiet)
    k = 0
    while e <= burn.e_min:
        if att <= burn.e_min or k > 100 * BLOCKS_PER_DAY:
            return float("inf")
        e = burn.next_ema(e, att)
        k += 1
    return k * BLOCK_SECONDS / 3600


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
    p(f"\nTransaction shapes: name | wire bytes | L | C_tx")
    for row in shape_rows():
        p(f"  {row[0]:44s} {row[1]:>7,} {row[2]:>10,} {row[3]:>12,}")
    pay = payment()
    p(f"\nPayment L by storage model: recommended {linear_cost(pay):,}, RAM {linear_cost(pay, RAM_UTXO):,}, "
      f"slow {linear_cost(pay, SLOW_STORAGE):,}")
    for n in (1, 120, 12_000_000):
        p(f"  envelope N={n:,}: calibration note {envelope_cost(n, 3 * n):,}, approved weights "
          f"{envelope_cost(n, 3 * n, replace(RECOMMENDED, wire_byte=WIRE_BYTE)):,}, as launched "
          f"0 (not charged)")
    for label, burn, fee_kb in cases():
        p(f"\nBlocks, {label} (S_lin {burn.s_lin}, S_quad {burn.s_quad}, E_min 2^{burn.e_min.bit_length() - 1})")
        for tps in (0, 1, 100, 1_000, 10_000, 100_000, 200_000):
            o = block_outcome(tps, burn, fee_kb, SET_A.tail)
            p(f"  {tps:>7,} tx/s: C {o.block_cost:.3e}, R {_fmt(xpi(o.required))} XPI, min-fee burn "
              f"{_fmt(xpi(o.burned_min))} XPI, fee/payment {o.fee_needed:,} atoms "
              f"(min {o.min_fee:,}); tail payout if users pay: {_fmt(xpi(o.payout_users_pay))} XPI")
    p("\nSpike cost from a quiet chain (E at E_min), R in XPI")
    for burn in (REC_100K, REC_1K, *ALTERNATIVES):
        cells = []
        for mult in (1, 2, 10):
            o = block_outcome(DESIGN_TPS * mult, burn, 100_000, SET_A.launch, ema=0)
            cells.append(f"{mult}x: {_fmt(xpi(o.required))}")
        p(f"  {burn.name:44s} " + "; ".join(cells))
    design = block_cost_at(DESIGN_TPS, REC_100K)
    p(f"\nDesign block (100,000 tx/s): {design:.4e} cu = {design / (env.cu_per_second * BLOCK_SECONDS):.2f} x "
      f"each single budget per {BLOCK_SECONDS} s ({env.cu_per_second * BLOCK_SECONDS:.2e} cu)")
    p("Design-load check: share of each budget used by 100,000 tx/s of payments")
    for label, kw in (("tree on 8 cores, branch nodes in RAM", {}),
                      ("tree on one thread (code as built), in-memory tree", {"parallel_tree": False}),
                      ("tree on one thread, DiskStateStore as built (1M coins)", {"parallel_tree": False, "key_ns": KEY_NS_DISK}),
                      ("tree on 8 cores, 3 uncached tree levels", {"uncached_levels": 3})):
        d = design_check(**kw)
        p(f"  {label:56s} " + ", ".join(f"{k} {100 * v:.0f}%" for k, v in d.items() if v)
          + f"; full at {max_tps(**kw):,.0f} tx/s")
    p("Worst shape per budget: reference-validator ns per cu of C_tx (tree on one thread), shape")
    for b, (v, label, c) in worst_per_cu(parallel_tree=False).items():
        p(f"  {b:9s} {v * 1e9:6.2f} ns ({label}, C_tx {c:,})")
    for label, budget in (("launch subsidy", SET_A.launch), ("year-4 subsidy", SET_A.year4), ("tail subsidy", SET_A.tail)):
        c = max_block_for_budget(REC_100K, budget)
        w = worst_block_seconds(c)
        ws = worst_block_seconds(c, parallel_tree=False)
        p(f"  one {label} burned buys C {c:.3e} ({c / design:.2f} x design): worst CPU {w['cpu'][0]:.0f} s, "
          f"bandwidth {w['bandwidth'][0]:.0f} s ({w['bandwidth'][0] * env.ref_bytes_per_second / 1e9:.1f} GB), "
          f"reads {w['reads'][0]:.0f} s, one-thread tree {ws['tree'][0]:.0f} s")
    w = worst_block_seconds(design)
    p(f"  a design-size block: worst CPU {w['cpu'][0]:.0f} s, bandwidth {w['bandwidth'][0]:.0f} s, reads {w['reads'][0]:.0f} s, "
      f"one-thread tree {worst_block_seconds(design, parallel_tree=False)['tree'][0]:.0f} s")
    mis = worst_per_cu(shapes=attack_shapes(SIG_ED25519_TARGET))["cpu"]
    p(f"  Ed25519 priced at {SIG_ED25519_TARGET:,} cu with the verifier as built: {mis[0] * design:,.0f} s for a design-size block")
    p("\nSingle-resource margin options: fee per payment at 100,000 tx/s (min 25,100), block one launch subsidy buys, worst seconds")
    for o in margin_options():
        r = margin_row(o)
        p(f"  {o.name:44s} payment C {r['payment_c']:,}, fee {r['fee_design']:,}, launch block {r['launch_multiple']:.2f} x design: "
          f"CPU {r['cpu_s']:.0f} s, bandwidth {r['bandwidth_s']:.0f} s, reads {r['reads_s']:.0f} s")
    p("\nAs-built option (state keys priced as one-thread work, design load the one-thread tree can carry)")
    for key_ns in (KEY_NS_DISK, KEY_NS_MEMORY):
        a = as_built_option(key_ns)
        p(f"  key {key_ns / 1000:.1f} us: payment L {a['payment_l']:,}, design {a['design_tps']:,.0f} tx/s, C {a['design_c']:.3e}, "
          f"E_min 2^{a['e_min'].bit_length() - 1}, fee at design {a['fee_design']:,}, launch subsidy buys {a['launch_multiple']:.2f} x design "
          f"({a['launch_tree_s']:.0f} s of tree)")
    h = key_charge_headroom()
    p(f"State-key CPU charge {h['cpu_cu']} cu covers margin x the in-memory update up to {h['keys_margin']:.1e} keys, "
      f"the unmargined time up to {h['keys_plain']:.1e}")
    p("\nEMA scenarios (recommended): E after day 1, 2, 3, 5, 10 (cu)")
    for name, loads in scenarios(REC_100K).items():
        e = run_ema(REC_100K, loads)
        pts = [e[d * BLOCKS_PER_DAY - 1] for d in (1, 2, 3, 5, 10)]
        p(f"  {name:36s} " + ", ".join(f"{v:.3e}" for v in pts))
    p(f"\nLiveness, G3 (coinbase with 4 outputs, approved schedule, tail with work at a millionth of its average, {_fmt(xpi(DEPRESSED_TAIL))} XPI):")
    for burn in (REC_100K, REC_1K, *ALTERNATIVES):
        lv = liveness(burn)
        p(f"  {burn.name:44s} C {lv['coinbase_block_cost']:,} cu, quiet-chain payout {_fmt(xpi(lv['payout']))} XPI, "
          f"ok {lv['ok']}; decayed burn that breaks it D* = {lv['threshold'] / SET_A.reserve:.2f} R_0")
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
        d = cpu_saturation(burn, fkb)
        p(f"CPU saturation ({label}): {d['shape']}, wire {d['wire']}, C_tx {d['C_tx']:,}; {d['txs_per_block']:,} tx/block, "
          f"C {d['block_cost']:.3e}; burn first block {_fmt(xpi(d['burn_first_block']))} XPI, per day "
          f"{_fmt(xpi(d['burn_per_day']))} XPI; byte fees alone {_fmt(xpi(d['byte_fees_per_day']))} XPI/day; "
          f"fee per tx if the attacker does not mine {d['fee_needed_first']:,} atoms")
    p("\nEMA shift: w | window hours | E after a 2x-design attack day | burned that day XPI | E_max | hours until E > E_min at 2x, 4x")
    for w, hours, e_end, burned, d_star, x2, x4 in w_rows():
        p(f"  w={w}: {hours:.1f} h, E {e_end:.3e}, burned {_fmt(xpi(burned))}, G3 D* {d_star / SET_A.reserve:.2f} R_0, "
          f"crossing {x2:.1f} h / {x4:.1f} h")
    for cap in (INVOCATION_CAP,):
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
