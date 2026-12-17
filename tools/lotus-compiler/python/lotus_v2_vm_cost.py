"""P05 static VM charge of one invocation, mirroring src/vm-cost.ts.

A port of the reference's size pass (tools/lotus-v2-reference,
vm_cost.static_size_cost) under the approved opcode schedule, plus 1 cu per
script byte. Every stack item carries an upper bound on its size; each
instruction is charged from its operand and result bounds; loops multiply their
body by the static bound and a conditional charges its dearer arm. Anything the
pass cannot follow is charged at MAX_ELEMENT_BYTES.
"""

from __future__ import annotations

from math import ceil

LIMIT = 8192
MAX_STACK_ITEMS = 1000
MIN_NUMERIC, MAX_NUMERIC, MAX_MUL = 16, 1024, 2048
ENFORCE_PER_OUTPUT = 1
# By selector: BIP340, P-256 ECDSA, strict Ed25519, secp256k1 ECDSA,
# ML-DSA-44, ML-DSA-65, ML-DSA-87. The VERIFY forms are deferred (BIP340 and Ed25519
# in a batch, ECDSA in parallel) and priced for a batch of one, the
# costliest a charge can be checked in (benchmark build 9439 on c2d-highcpu-32;
# lotusd vm_cost.inc); ML-DSA is checked inline and costs the same in both forms.
CHECKDATASIG_PRICES = (320, 870, 49_400, 330, 730, 1_150, 2_000)
CHECKDATASIGVERIFY_PRICES = (320, 870, 41_000, 330, 730, 1_150, 2_000)
MERKLE_STEP_PRICES = (2, 2, 2, 4)
SIGNATURE_PRICE = 320
VERIFY_SIGNATURE_PRICE = 320
MAX_CHECKMULTISIG_KEYS = 64
# BLS_G1_MSM and BLS_PAIRING_CHECK: (base, per term or pair, most terms or
# pairs); the count is the constant just before the opcode, else the most.
BLS_PRICES = {0xF7: (300, 1_300, 64), 0xF8: (3_600, 2_600, 16)}


def roll_depth_cost(depth: int) -> int:
    """Linear depth surcharge for ROLL (0x7e) under approved pricing."""
    return depth // 32
# SHRINCS (BIP 363) in CHECKDATASIG(VERIFY) / CHECKDATAMULTISIG(VERIFY) as
# algorithms 7 (either), 8 (stateful only), and 9 (stateless only), with empty
# context: one price for both plain and VERIFY forms; lotusd vm_cost.inc.
SHRINCS_STATELESS = 8_000
SHRINCS_STATEFUL = 800
SHRINCS_LEVEL = 2
SHRINCS_MESSAGE_PER_KIB = 5


def shrincs_cu(algorithm, sig, msg):
    """SHRINCS check (algorithms 7, 8, 9) from the signature and message bounds
    and the constant algorithm just before the opcode."""
    if algorithm != 8 and sig >= 5777:
        verify = SHRINCS_STATELESS
    else:
        verify = SHRINCS_STATEFUL + SHRINCS_LEVEL * min(255, (sig - 532) // 16 if sig >= 532 else 0)
    return verify + -(-SHRINCS_MESSAGE_PER_KIB * msg // 1024)

_COSTS: dict[int, tuple[int, int, int] | int] = {}
for _op in (0x98, 0x99, 0x9A, 0x9B, 0x9E, 0x9F, 0xAD, 0xAE):
    _COSTS[_op] = (2, 20, 20)
for _op in (0x9C, 0x9D, 0xA4, 0xA5, 0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xAB, 0xAC, 0xAF):
    _COSTS[_op] = (2, 25, 1)
_COSTS.update({
    0xEB: (2, 0, 0), 0x88: (1, 0, 1), 0x8A: (2, 25, 4), 0x8B: (2, 17, 17), 0x94: (1, 11, 1), 0x95: (1, 0, 1), 0x96: (1, 0, 1), 0x97: (1, 6, 0), 0xA0: (2, 7, 7),
    0xA1: (2, 24, 24), 0xA2: (2, 24, 24), 0xA3: (2, 25, 25), 0xB0: (2, 9, 9), 0xB1: (2, 9, 9), 0xB2: (2, 8, 8),
    0xB3: (3, 175, 1), 0xB4: (4, 34, 1), 0xB5: (4, 0, 0), 0xB6: (3, 0, 0), 0x83: (3, 3, 1), 0x84: (3, 16, 0), 0xf9: (3, 3, 1), 0xfa: (3, 4, 1), 0xB7: (3, 16, 0), 0xB8: (3, 5, 0), 0xB9: (4, 5, 0), 0xBA: (2, 11, 0), 0xBE: (2, 14, 0),
    0xBF: (3, 0, 0), 0xC2: (4, 0, 1), 0xC3: (2, 11, 0), 0xC7: 515,
    0xBB: SIGNATURE_PRICE, 0xBC: VERIFY_SIGNATURE_PRICE,  # CHECKSIG, CHECKSIGVERIFY
})


def _charge(op: int, operands, results) -> int:
    f = _COSTS.get(op, (1, 1, 1))
    if isinstance(f, int):
        return f
    return f[0] + ceil((f[1] * sum(operands) + f[2] * sum(results)) / 1024)


# Unassigned one-byte opcodes. All EXT2 selectors also succeed automatically.
SUCCESS = frozenset((0x5E, 0x5F, 0x67, 0x68, 0x6E, 0x6F, 0x82, 0x87, 0xFB, 0xFC))


def _decode(script: bytes):
    if len(script) > 10_000:
        raise ValueError("script exceeds explicit bound")
    items = []
    i = 0
    while i < len(script):
        op = script[i]
        i += 1
        if op == 0xFF:
            if i == len(script):
                raise ValueError("truncated EXT2")
            return None
        if op == 0x6C:
            raise ValueError("EMITLOG is invalid on-chain")
        if op in SUCCESS:
            return None
        if 1 <= op <= 0x4C:
            n = op
            if op == 0x4C:
                if i == len(script):
                    raise ValueError("truncated PUSHDATA")
                n = script[i]
                i += 1
                if n == 0xFD:
                    if i + 2 > len(script):
                        raise ValueError("truncated CompactSize")
                    n = script[i] | (script[i + 1] << 8)
                    i += 2
                    if n < 0xFD:
                        raise ValueError("nonminimal CompactSize")
                elif n >= 0xFE or 1 <= n <= 75:
                    raise ValueError("invalid PUSHDATA length")
            if n > LIMIT or i + n > len(script):
                raise ValueError("invalid push size")
            items.append((op, script[i:i + n]))
            i += n
        else:
            items.append((op, None))
    cursor = 0

    def sequence(stops, depth=0, loops=0):
        nonlocal cursor
        if depth > 64:
            raise ValueError("AST depth exceeded")
        if loops > 2:
            raise ValueError("loop nesting exceeds two")
        nodes = []
        while cursor < len(items):
            ins = items[cursor]
            cursor += 1
            op = ins[0]
            if op in (0x63, 0x64, 0x6A):
                if op not in stops:
                    raise ValueError("unmatched structure delimiter")
                return nodes, op
            if op in (0x61, 0x62):
                then, end = sequence((0x63, 0x64), depth + 1, loops)
                other, has_else = [], end == 0x63
                if end == 0x63:
                    other, end = sequence((0x64,), depth + 1, loops)
                if end != 0x64:
                    raise ValueError("unclosed IF")
                nodes.append(("cond", op, then, other, has_else))
            elif op == 0x69:
                body, end = sequence((0x6A,), depth + 1, loops + 1)
                if end != 0x6A:
                    raise ValueError("unclosed ENUMERATE")
                nodes.append(("loop", body))
            else:
                nodes.append(("ins", op, ins[1]))
        return nodes, None

    return sequence(())[0]


def modular_surcharge(op, a, m, bits=0, b=0):
    """The limb surcharge MULMOD (83), MODEXP (f9) and MODINV (fa) add to their operands."""
    def lim(n):
        return max(1, (min(n, 1024) + 15) // 16)
    la, lm = lim(a), lim(m)
    def q(lx):  # quotient limbs of dividing an lx-limb operand by m
        return lx - lm + 1 if lx >= lm else 1

    # MODEXP's base pays for all its limbs: the price cannot see how much
    # of m's width its value fills.
    if op == 0x83:
        lb = lim(b)
        return (la * lb + (la + lb) * lm + 16 * (q(la) + q(lb)) + 80 * lm) * 16
    if op == 0xf9:
        return (la * lm + 16 * la + 80 * lm + bits * (96 + 8 * lm * lm)) * 16
    return (la * lm + 4800 * lm + 320 * lm * lm) * 16


def _literal(ins):
    if ins is None:
        return None
    _, op, data = ins
    if data is not None:
        return int.from_bytes(data, "little", signed=True) if len(data) == 16 else None
    if op == 0:
        return 0
    if op == 0x4D:
        return -1
    if 0x4E <= op <= 0x5D:
        return op - 0x4D
    return None


WOTS_PK_FALLBACK_CU = 17_380
_WOTS_W_BITS = (2, 4, 8)


def _decode_wots_pk_params(raw: int | None):
    if raw is None or raw < 0 or raw > 0x1FFFFFF:
        return None
    hash_alg = raw & 3
    if hash_alg not in (0, 1):
        return None
    n_code = (raw >> 2) & 1
    n = 16 if n_code == 0 else 32
    w_code = (raw >> 3) & 3
    if w_code > 2:
        return None
    b = _WOTS_W_BITS[w_code]
    w = 1 << b
    mode = (raw >> 5) & 3
    if mode > 2:
        return None
    adrs_mode = (raw >> 7) & 3
    if adrs_mode > 1 or (adrs_mode == 0) != (mode == 2):
        return None
    if mode == 2 and n_code != 1:
        return None
    target_sum = (raw >> 9) & 0xFFFF
    len1 = (8 * n) // b
    if mode == 1:
        max_sum = len1 * (w - 1)
        if not 1 <= target_sum <= max_sum - 1:
            return None
        L = len1
    else:
        if target_sum != 0:
            return None
        max_cs = len1 * (w - 1)
        len2 = (max_cs.bit_length() + b - 1) // b
        L = len1 + len2
    return (n, w, mode, target_sum, L)


def _decode_tweak_merkle_params(raw: int | None):
    if raw is None or raw < 0 or raw > 31:
        return None
    hash_alg = raw & 3
    if hash_alg not in (0, 1):
        return None
    n = 16 if ((raw >> 2) & 1) == 0 else 32
    hash_leaf = (raw >> 4) & 1
    return (n, hash_leaf)


def _wots_pk_cu(previous) -> int:
    params = _decode_wots_pk_params(_literal(previous))
    if params is None:
        return WOTS_PK_FALLBACK_CU
    n, w, mode, target_sum, L = params
    c_t = (22 + L * n + 9 + 63) // 64
    s_max = L * (w - 1) - target_sum if mode == 1 else L * (w - 1)
    grind = 1 if mode == 1 else 0
    return 4 + 2 * (s_max + c_t + grind)


def _tweak_merkle_cu(previous, proof_bound: int | None) -> int:
    pb = LIMIT if proof_bound is None else proof_bound
    params = _decode_tweak_merkle_params(_literal(previous))
    if params is None:
        return 3 + 4 * (min(255, pb // 16) + 1)
    n, hash_leaf = params
    step_cost = 4 if n == 32 else 2
    return 3 + step_cost * (min(255, pb // n) + hash_leaf)


def _multisig_counts(previous, before):
    """CHECKMULTISIG's counts (m, n), when they are constants pushed by the
    two instructions just before it with 1 <= m <= n <= 64."""
    n, m = _literal(previous), _literal(before)
    if n is None or m is None or not 1 <= m <= n <= MAX_CHECKMULTISIG_KEYS:
        return None
    return m, n


def _data_multisig_counts(previous, before, earlier):
    """CHECKDATAMULTISIG's counts (m, n): `<m> <n> <algorithm> fd`, read only
    when the algorithm is a constant too, so that the two instructions before
    it are the counts."""
    if _literal(previous) is None:
        return None
    return _multisig_counts(before, earlier)


def _cs(n: int) -> int:
    return 1 if n < 253 else 3 if n <= 0xFFFF else 5 if n <= 0xFFFFFFFF else 9


MAX_OUTPUT_BRANCHES, MAX_OUTPUT_PATHS = 4, 6


def _template_stack_operands(t: bytes):
    """How many stack operands ENFORCEOUTPUT pops besides its claim and
    template, for template bytes the node's ParseOutputTemplate accepts; None
    for a malformed template."""
    at = 0

    def le(width):
        nonlocal at
        if len(t) - at < width:
            return None
        v = int.from_bytes(t[at:at + width], "little")
        at += width
        return v

    def skip(width):
        nonlocal at
        if len(t) - at < width:
            return False
        at += width
        return True

    def compact(cap):
        lead = le(1)
        if lead is None:
            return None
        if lead < 253:
            return lead if lead <= cap else None
        width = 2 if lead == 253 else 4 if lead == 254 else 8
        v = le(width)
        if v is None or v < (253 if width == 2 else 0x10000 if width == 4 else 0x100000000):
            return None
        return v if v <= cap else None

    flags = le(1)
    if flags is None:
        return None
    value_mode, token_mode, paths_mode, burn = flags & 3, (flags >> 2) & 3, (flags >> 4) & 3, bool(flags & 0x40)
    if paths_mode == 3:
        return None
    if value_mode in (1, 2) and not skip(8):
        return None
    if token_mode == 2 and not skip(32):
        return None
    count, mask, stack_mask, state_mode, output_mode = le(1), le(2), le(2), le(1), le(1)
    if None in (count, mask, stack_mask, state_mode, output_mode):
        return None
    if count > MAX_OUTPUT_BRANCHES or state_mode > 2 or output_mode > 2 or mask & stack_mask:
        return None
    if count and (mask | stack_mask) >> count:
        return None
    if state_mode == 1:
        if len(t) - at < 32 or not any(t[at:at + 32]):
            return None
        at += 32
    if output_mode == 1 and not skip(2):
        return None
    if not skip(32 * bin(mask).count("1")):
        return None
    paths = 0
    if paths_mode == 1:
        path_count = compact(MAX_OUTPUT_PATHS)
        if path_count is None:
            return None
        paths = path_count
        for _ in range(path_count):
            length = compact(MAX_OUTPUT_BRANCHES)
            if length is None:
                return None
            for _ in range(length):
                if compact(MAX_OUTPUT_BRANCHES - 1) is None:
                    return None
    if at != len(t):
        return None
    if burn and (paths_mode == 2 or (paths_mode == 1 and paths > 0)):
        return None
    return ((1 if value_mode == 3 else 0) + bin(stack_mask).count("1") + (1 if state_mode == 2 else 0)
            + (1 if output_mode == 2 else 0))


NUMERIC = frozenset((0x78, 0x8B, 0x8C, *range(0x98, 0xB5), 0xC8, 0xC9, 0xCA, 0xCB, 0xCC, 0xCD,
                     0xD0, 0xD1, 0xD3, 0xD4, 0xD5, 0xD6, 0xD8, 0xDA, 0xDE, 0xE0, 0xE1, 0xE3, 0xE5, 0xE8, 0xE9, 0xEA,
                     0xF1, 0xF5, 0xF6, 0x85))
# READCOIN fields that push a number, and those that push a 32-byte hash.
READCOIN_NUMBER_FIELDS = frozenset((0, 1, 4, 9, 12))
READCOIN_HASH_FIELDS = frozenset((2, 3, 5, 6, 7, 8, 11))
HASHES = frozenset((0x84, *range(0xB7, 0xBB), 0xBE, 0xBF, 0xC0, 0xC1, 0xC2, 0xC7, 0xCE, 0xCF, 0xD2, 0xD7, 0xD9, 0xE2, 0xE4,
                    0xEE, 0xEF, 0xF2))
FIELD_READS = frozenset((0xDB, 0xDC, 0xE6, 0xE7, 0xF0))
_ABSENT = object()  # a path that never reaches the end of a sequence


class _Under(Exception):
    pass


def _merge(a, b):
    if a is _ABSENT:
        return b
    if b is _ABSENT:
        return a
    if a is None or b is None or len(a[0]) != len(b[0]) or len(a[1]) != len(b[1]):
        return None
    return ([max(x, y) for x, y in zip(a[0], b[0])], [max(x, y) for x, y in zip(a[1], b[1])])


def _same_height(a, b) -> bool:
    return a not in (None, _ABSENT) and b not in (None, _ABSENT) and len(a[0]) == len(b[0]) and len(a[1]) == len(b[1])


def static_invocation_cu(script: bytes, initial_sizes, input_count: int, output_count: int,
                         fields: dict[int, list[int]] | None = None) -> int:
    ast = _decode(script)
    if ast is None:
        return len(script)
    fields = fields or {}

    def scan(op):
        return ENFORCE_PER_OUTPUT * output_count if op == 0xEB else 0

    def selector_price(prices, previous):
        selector = _literal(previous)
        return prices[selector] if selector is not None and 0 <= selector < len(prices) else max(prices)

    def operation_cu(op, operands, results, previous, proof_bound=None, before=None, earlier=None):
        if op == 0xB5:
            return _wots_pk_cu(previous)
        if op == 0xB6:
            return _tweak_merkle_cu(previous, proof_bound)
        if op in (0xBD, 0xC6):
            alg = _literal(previous)
            if alg in (7, 8, 9):
                # Operands in pop order: algorithm, key, message, signature.
                bound = lambda i: operands[i] if len(operands) > i else LIMIT
                return shrincs_cu(alg, bound(3), bound(2))
            return selector_price(CHECKDATASIG_PRICES if op == 0xBD else CHECKDATASIGVERIFY_PRICES, previous)
        if op in (0xC4, 0xC5):
            counts = _multisig_counts(previous, before)
            price = SIGNATURE_PRICE if op == 0xC4 else VERIFY_SIGNATURE_PRICE
            return price * (counts[0] if counts else MAX_CHECKMULTISIG_KEYS)
        if op in (0xFD, 0xFE):
            # CHECKDATAMULTISIG(VERIFY): CHECKDATASIG(VERIFY)'s price for the
            # algorithm, once for each of the m signatures (64 when m is not read).
            alg = _literal(previous)
            counts = _data_multisig_counts(previous, before, earlier)
            repeats = counts[0] if counts else MAX_CHECKMULTISIG_KEYS
            if alg in (7, 8, 9):
                if len(operands) >= repeats + 5:
                    msg_bound = operands[-2 - repeats]
                    sig_bound = max(operands[-1 - repeats:-1])
                else:
                    msg_bound = LIMIT
                    sig_bound = LIMIT
                return shrincs_cu(alg, sig_bound, msg_bound) * repeats
            prices = CHECKDATASIG_PRICES if op == 0xFD else CHECKDATASIGVERIFY_PRICES
            return selector_price(prices, previous) * repeats
        if op in BLS_PRICES:
            base, each, cap = BLS_PRICES[op]
            k = _literal(previous)
            return base + each * (k if k is not None and 1 <= k <= cap else cap)
        if op in (0xC0, 0xC1):
            cap = 64 if op == 0xC0 else 256
            steps = min(cap, (LIMIT if proof_bound is None else proof_bound) // 32)
            return 3 + selector_price(MERKLE_STEP_PRICES, previous) * steps
        return _charge(op, operands, results) + scan(op)

    def worst(op, previous=None, before=None, earlier=None):
        ops = [LIMIT] * 6
        if op == 0xEB:
            ops = [LIMIT] * 21
        if op == 0xC3:
            ops = [LIMIT] * 65 + [_cs(64) + 64 * _cs(LIMIT)]
        if op in (0xA0, 0xA1, 0xA2, 0xB2, 0xB3, 0xB4):
            l = max(1, (min(LIMIT, 1024) + 15) // 16)
            if l * l > 1:
                ops = ops + [(l * l - 1) * 16]
        if op in (0x83, 0xf9, 0xfa):
            ops = ops + [modular_surcharge(op, LIMIT, LIMIT, 8 * min(LIMIT, 1024), LIMIT)]
        return operation_cu(op, ops, [LIMIT] * 4, previous, None, before, earlier) + (
            roll_depth_cost(MAX_STACK_ITEMS) if op == 0x7E else 0
        )

    def clamp(n):
        return min(max(n, MIN_NUMERIC), MAX_NUMERIC)

    def limbs(n):
        return max(1, (min(n, MAX_NUMERIC) + 15) // 16)

    def transfer(ins, state, previous, before, earlier=None):
        _, op, data = ins
        if state is None:
            return None, worst(op, previous, before, earlier)
        main, alt = list(state[0]), list(state[1])
        operands, result = [], []
        proof_bound = None
        roll_depth = 0

        def pop():
            if not main:
                raise _Under()
            s = main.pop()
            operands.append(s)
            return s

        def push(s):
            v = min(s, LIMIT)
            main.append(v)
            result.append(v)

        def need(n):
            if len(main) < n:
                raise _Under()

        try:
            if data is not None:
                push(len(data))
            elif op == 0 or 0x4D <= op <= 0x5D:
                push(16)
            elif op in (0x60, 0x66):
                pass
            elif op == 0x70:
                alt.append(pop())
            elif op == 0x71:
                if not alt:
                    raise _Under()
                s = alt.pop()
                operands.append(s)
                push(s)
            elif op == 0x72:
                pop(); pop()
            elif op in (0x73, 0x74, 0x75):
                count, offset = {0x73: (2, 2), 0x74: (3, 3), 0x75: (2, 4)}[op]
                need(offset)
                for s in main[len(main) - offset:len(main) - offset + count]:
                    push(s)
            elif op in (0x76, 0x77):
                count = 6 if op == 0x76 else 4
                need(count)
                tail = main[-count:]
                operands.extend(tail)
                main[-count:] = tail[2:] + tail[:2]
            elif op == 0x78:
                push(16)
            elif op == 0x79:
                pop()
            elif op == 0x7A:
                need(1); operands.append(main[-1]); push(main[-1])
            elif op == 0x7B:
                need(2); operands.append(main.pop(-2))
            elif op == 0x7C:
                need(2); operands.append(main[-2]); push(main[-2])
            elif op in (0x7D, 0x7E):
                pop()
                index = _literal(previous)
                if index is not None and 0 <= index < len(main):
                    roll_depth = index
                    chosen = main[len(main) - 1 - index]
                    operands.append(chosen)
                    push(chosen if op == 0x7D else main.pop(len(main) - 1 - index))
                else:
                    roll_depth = len(main) - 1 if main else 0
                    largest = max(main) if main else LIMIT
                    operands.append(largest)
                    if op == 0x7D:
                        push(largest)
                    else:
                        main[:] = [largest] * len(main)
            elif op == 0x7F:
                need(3); t = main[-3:]; operands.extend(t); main[-3:] = [t[1], t[2], t[0]]
            elif op == 0x80:
                need(2); t = main[-2:]; operands.extend(t); main[-2:] = [t[1], t[0]]
            elif op == 0x81:
                need(2); a, b = main[-2:]; operands.extend((a, b)); main[-2:] = [b, a, b]; result.append(b)
            elif op == 0x88:
                b, a = pop(), pop(); push(a + b)
            elif op == 0x89:
                pop(); s = pop(); push(s); push(s)
            elif op == 0x8A:
                pop(); pop(); w = _literal(previous)
                push(w if w is not None and 0 <= w <= LIMIT else LIMIT)
            elif op == 0x8B:
                push(clamp(pop()))
            elif op == 0x8C:
                need(1); operands.append(main[-1]); push(16)
            elif op == 0x8D:
                push(pop())
            elif op in (0x8E, 0x8F, 0x90, 0x93):
                b, a = pop(), pop(); push(max(a, b))
                if op == 0x93:
                    push(max(a, b))
            elif op in (0x91, 0x92):
                pop(); pop()
                if op == 0x91:
                    push(16)
            elif op == 0x94:
                pop(); push(pop())
            elif op == 0x83:
                m, b, a = pop(), pop(), pop()
                operands.append(modular_surcharge(op, a, m, b=b)); push(clamp(m))
            elif op == 0xf9:
                # A constant exponent just before is priced at its bit length.
                e, m, a = pop(), pop(), pop()
                lit = _literal(previous)
                bits = max(lit, 0).bit_length() if lit is not None else 8 * min(e, MAX_NUMERIC)
                operands.append(modular_surcharge(op, a, m, bits)); push(clamp(m))
            elif op == 0xfa:
                m, a = pop(), pop()
                operands.append(modular_surcharge(op, a, m)); push(clamp(m))
            elif op == 0x97:
                pop(); push(16)
            elif op == 0x95:
                pop(); pop(); s = pop(); n = _literal(previous)
                push(min(n, s) if n is not None and 0 <= n <= LIMIT else s)
            elif op == 0x96:
                pop(); pop(); repl, s = pop(), pop(); n = _literal(previous)
                push(max(0, s - n) + repl if n is not None and 0 <= n <= LIMIT else s + repl)
            elif 0x98 <= op < 0x9E or op in (0xB3, 0xB4):
                a = pop()
                if op in (0xB3, 0xB4) and limbs(a) > 1:
                    operands.append((limbs(a) ** 2 - 1) * 16)
                push(16 if op in (0x9C, 0x9D, 0xB3) else clamp(a))
            elif op in (0x9E, 0x9F, 0xA0, 0xA1, 0xA2, 0xA3) or 0xA4 <= op < 0xAF:
                b, a = pop(), pop()
                ca, cb = clamp(a), clamp(b)
                if op in (0xA0, 0xA1, 0xA2) and limbs(a) * limbs(b) > 1:
                    operands.append((limbs(a) * limbs(b) - 1) * 16)
                if op == 0xA0:
                    # A product is as wide as it needs to be, up to the sum of its
                    # operands' widths, and every later instruction is charged by that.
                    push(min(MAX_MUL, ca + cb))
                elif op == 0xA3:
                    push(ca)
                elif op in (0x9E, 0x9F, 0xA1, 0xA2, 0xAD, 0xAE):
                    push(max(ca, cb))
                elif op != 0xA7:
                    push(16)
            elif op in (0xAF, 0xB0, 0xB1):
                pop(); b, a = pop(), pop()
                if op == 0xAF:
                    push(16)
                else:
                    push(clamp(max(a, b))); push(16)
            elif op == 0xB2:
                b, a = pop(), pop()
                if limbs(a) * limbs(b) > 1:
                    operands.append((limbs(a) * limbs(b) - 1) * 16)
                w = clamp(max(a, b)); push(w); push(w)
            elif op == 0xB5:
                for _ in range(5):
                    pop()
                params = _decode_wots_pk_params(_literal(previous))
                push(params[0] if params is not None else 32)
            elif op == 0xB6:
                for i in range(5):
                    s = pop()
                    if i == 3:
                        proof_bound = s
                params = _decode_tweak_merkle_params(_literal(previous))
                push(params[0] if params is not None else 32)
            elif op in HASHES:
                arity = {0xBF: 2, 0xC0: 3, 0xC1: 4, 0xC2: 1, 0xC7: 4, 0xD9: 2, 0xE4: 2}.get(op, 0 if op in (0xCE, 0xCF, 0xF2) else 1)
                for i in range(arity):
                    s = pop()
                    if op in (0xC0, 0xC1) and i == 1:
                        proof_bound = s
                push(32)
            elif op == 0xEB:
                # Exact only for `<template push> <claim push> ENFORCEOUTPUT`: the
                # template then fixes how many operands are popped. Nothing is pushed.
                extra = (_template_stack_operands(before[2])
                         if previous is not None and previous[1] <= 0x5D and before is not None
                         and before[2] is not None else None)
                if extra is None:
                    return None, worst(op)
                pop(); pop()  # claim, template
                for _ in range(extra):
                    pop()
            elif op == 0xC3:
                k = _literal(previous)
                if k is None or not 0 <= k <= 64:
                    return None, worst(op)
                pop()
                framing = _cs(k)
                for _ in range(k):
                    framing += _cs(pop())
                operands.append(framing)
                push(32)
            elif op in (0xBB, 0xBC):
                pop(); pop()
                if op == 0xBB:
                    push(16)
            elif op in (0xC4, 0xC5):
                # bitfield sig_1..sig_m key_1..key_n N(m) N(n) -> Boolean (C4) or nothing (C5)
                counts = _multisig_counts(previous, before)
                if counts is None:
                    return None, worst(op, previous, before)
                for _ in range(counts[0] + counts[1] + 3):
                    pop()
                if op == 0xC4:
                    push(16)
            elif op in (0xBD, 0xC6):
                pop(); pop(); pop(); pop()
                if op == 0xBD:
                    push(16)
            elif op in (0xFD, 0xFE):
                # bitfield sig_1..sig_m message key_1..key_n N(m) N(n) N(algorithm)
                # -> Boolean (FD) or nothing (FE)
                counts = _data_multisig_counts(previous, before, earlier)
                if counts is None:
                    return None, worst(op, previous, before, earlier)
                for _ in range(counts[0] + counts[1] + 5):
                    pop()
                if op == 0xFD:
                    push(16)
            elif op in BLS_PRICES:
                # p_1 s_1 .. p_k s_k N(k) -> G1 point (F7); g1_1 g2_1 .. N(k) -> Boolean (F8)
                k = _literal(previous)
                if k is None or not 1 <= k <= BLS_PRICES[op][2]:
                    return None, worst(op, previous)
                for _ in range(2 * k + 1):
                    pop()
                push(48 if op == 0xF7 else 16)
            elif op == 0xDD:
                pop(); pop(); push(16)
            elif op == 0xEC:
                pop(); push(16); push(16)
            elif op == 0xED:
                # STATEVERIFY: Hash32 -> empty; the root is charged at its bound.
                pop()
            elif op in (0xF3, 0xF4):
                # CHECKLOCKTIMEVERIFY, CHECKSEQUENCEVERIFY: N(kind) N(bound) -> empty.
                pop(); pop()
            elif op == 0xDF:
                pop(); pop(); pop(); push(LIMIT)
            elif op == 0x86:
                # READCOIN: j field -> item. A literal field just before fixes the
                # item's size; any other field is bounded by the element limit.
                field = _literal(previous); pop(); pop()
                push(16 if field in READCOIN_NUMBER_FIELDS else 32 if field in READCOIN_HASH_FIELDS else LIMIT)
            elif op in NUMERIC:
                if op in (0xD1, 0xD3, 0xD4, 0xD5, 0xD6, 0xD8, 0xDA, 0xDE, 0xE0, 0xE1, 0xE3, 0xE5):
                    pop()
                if op in (0xE8, 0xE9, 0xEA):
                    pop(); pop()
                push(16)
            elif op in FIELD_READS:
                index = _literal(previous)
                for _ in range(2 if op in (0xDB, 0xE6) else 0 if op == 0xF0 else 1):
                    pop()
                sizes = fields.get(op)
                if op == 0xF0:
                    push(len(script))
                elif sizes and index is not None and 0 <= index < len(sizes):
                    push(sizes[index])
                else:
                    push(max(sizes) if sizes else LIMIT)
            else:
                return None, worst(op)
        except _Under:
            return None, worst(op, previous, before, earlier)
        return (main, alt), operation_cu(op, operands, result, previous, proof_bound, before, earlier) + (
            roll_depth_cost(roll_depth) if op == 0x7E else 0
        )

    def drop(state, n):
        return (state[0][:-n], state[1]) if state is not None and len(state[0]) >= n else None

    def sequence(nodes, state, entries):
        current = state
        exits: dict[int, object] = {}
        total = worst_total = 0
        previous = before = earlier = None

        def exit_to(depth, s):
            exits[depth] = _merge(exits.get(depth, _ABSENT), s)

        for node in nodes:
            starting = None if current is _ABSENT else current
            if node[0] == "ins":
                op = node[1]
                if op in (0x6B, 0x6D):
                    after = drop(starting, 1 if op == 0x6B else 2)
                    lit = _literal(previous)
                    targets = [1] if lit == 1 and entries else range(1, len(entries) + 1)
                    for depth in targets:
                        exit_to(depth, after if _same_height(after, entries[len(entries) - depth]) else None)
                    # The depth is charged at the bound of the stack slot it is popped from.
                    depth_size = starting[0][-1] if starting is not None and starting[0] else LIMIT
                    if op == 0x6B:
                        part = _charge(op, [depth_size], [])
                        current = _ABSENT
                    else:
                        cond = starting[0][-2] if starting is not None and len(starting[0]) >= 2 else LIMIT
                        part = _charge(op, [depth_size, cond], [])
                        current = after if current is not _ABSENT else _ABSENT
                elif op == 0x65:
                    nxt = drop(starting, 1)
                    part = _charge(op, [starting[0][-1] if starting is not None and starting[0] else LIMIT], [])
                    current = nxt if current is not _ABSENT else _ABSENT
                else:
                    nxt, part = transfer(node, starting, previous, before, earlier)
                    current = nxt if current is not _ABSENT else _ABSENT
                worst_part = worst(op, previous, before, earlier)
                earlier, before, previous = before, previous, node
            elif node[0] == "cond":
                _, op, then, other, has_else = node
                cond = starting[0][-1] if starting is not None and starting[0] else LIMIT
                arm = drop(starting, 1)
                left, right = sequence(then, arm, entries), sequence(other, arm, entries)
                frame = _charge(0x64, [], []) + (_charge(0x63, [], []) if has_else else 0)
                part = _charge(op, [cond], []) + frame + max(left[0], right[0])
                worst_part = _charge(op, [LIMIT] * 6, [LIMIT] * 4) + frame + max(left[3], right[3])
                current = _merge(left[1], right[1]) if current is not _ABSENT else _ABSENT
                for source in (left[2], right[2]):
                    for d, s in source.items():
                        exit_to(d, s)
                previous = before = earlier = None
            else:
                count_size = min(starting[0][-1], MAX_NUMERIC) if starting is not None and starting[0] else MAX_NUMERIC
                entry = drop(starting, 1)
                prev_op = previous[1] if previous is not None and previous[2] is None else None
                lit = input_count if prev_op == 0xC9 else output_count if prev_op == 0xCA else _literal(previous)
                bound = lit if lit is not None and 0 <= lit <= 256 else 256
                start = (entry[0] + [16], entry[1]) if entry is not None else None
                inner = entries + [entry]
                body = sequence(node[1], start, inner)

                def blow_up(b):
                    return (b[3], None, {d: None for d in b[2]}, b[3])

                joined = _merge(body[1], body[2].get(1, _ABSENT))
                if joined is not _ABSENT and _same_height(joined, entry):
                    widened = ([LIMIT if x > y else y for x, y in zip(joined[0], entry[0])],
                               [LIMIT if x > y else y for x, y in zip(joined[1], entry[1])])
                    second = sequence(node[1], (widened[0] + [16], widened[1]), inner)
                    second_joined = _merge(second[1], second[2].get(1, _ABSENT))
                    if (second_joined is not _ABSENT and _same_height(second_joined, widened)
                            and all(x <= y for x, y in zip(second_joined[0] + second_joined[1], widened[0] + widened[1]))):
                        body, post = second, _merge(entry, second_joined)
                    else:
                        body, post = blow_up(second), None
                elif joined is _ABSENT:
                    post = _merge(entry, body[2].get(1, _ABSENT))
                else:
                    body, post = blow_up(body), None
                step = _charge(0x6A, [], [])
                part = _charge(0x69, [count_size], []) + bound * (step + body[0])
                worst_part = _charge(0x69, [LIMIT] * 6, [LIMIT] * 4) + bound * (step + body[3])
                current = post if current is not _ABSENT else _ABSENT
                for d, s in body[2].items():
                    if d > 1:
                        exit_to(d - 1, s)
                previous = before = earlier = None
            total += part
            worst_total += worst_part
        return total, current, exits, worst_total

    sizes = [min(s, LIMIT) for s in initial_sizes]
    return len(script) + sequence(ast, (sizes, []), [])[0]
