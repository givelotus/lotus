"""P05 abstract size bounds and deterministic static VM cost algebra.

Only charges are selected here. Unknown syntax paths use the element maximum;
this pass never decides invocation validity.
"""

from dataclasses import dataclass
from typing import Mapping, Sequence

from .encoding import Output, encode_output
from .resources import (MERKLE_BASE, MERKLE_STEP, SIG_ED25519, bls_charge, bls_count,
                        checkdatasig_charge, roll_depth_cost, HARD_ELEMENT_BYTES,
                        BLS_MSM_MAX_TERMS, BLS_PAIRING_MAX_PAIRS,
                        TWEAK_MERKLE_BASE, WOTS_PK_BASE)
from .vm import (Conditional, Instruction, Loop, Node, UnsupportedFeature,
                 VMError, VMProfile, U128_MAX, MIN_NUMERIC_BYTES,
                 MAX_NUMERIC_BYTES, MAX_MUL_BYTES, MAX_CHECKMULTISIG_KEYS,
                 WOTS_PK_FALLBACK_STEPS, _checked_cost,
                 parse_tweak_merkle_params, parse_wots_params)
from .vm_context import InvocationContext


@dataclass(frozen=True)
class SizeState:
    main: tuple[int, ...] | None
    alt: tuple[int, ...] | None


UNKNOWN = SizeState(None, None)


@dataclass(frozen=True)
class SizeCharge:
    cost: int
    state: SizeState | None
    exits: Mapping[int, SizeState]
    worst_cost: int


def _merge(a: SizeState | None, b: SizeState | None) -> SizeState | None:
    if a is None:
        return b
    if b is None:
        return a
    if a.main is None or b.main is None or len(a.main) != len(b.main) or len(a.alt) != len(b.alt):
        return UNKNOWN
    return SizeState(tuple(map(max, a.main, b.main)), tuple(map(max, a.alt, b.alt)))


def _same_height(a: SizeState, b: SizeState) -> bool:
    return (a.main is not None and b.main is not None and
            len(a.main) == len(b.main) and len(a.alt) == len(b.alt))


def _loop_bound(previous: Instruction | None, input_count: int, output_count: int) -> int:
    """P05 static loop bound, read from the instruction that pushes it."""
    if previous is not None and previous.data is None and previous.opcode == 0xc9:
        return input_count
    if previous is not None and previous.data is None and previous.opcode == 0xca:
        return output_count
    literal = _literal(previous)
    return literal if literal is not None and 0 <= literal <= 256 else 256


def _limbs(size: int) -> int:
    return max(1, (min(size, MAX_NUMERIC_BYTES) + 15) // 16)


def modular_surcharge(op: int, a: int, m: int, bits: int = 0, b: int = 0) -> int:
    """The limb surcharge MULMOD, MODEXP and MODINV add to their operands.

    ``a``, ``b`` and ``m`` are byte bounds; ``bits`` is MODEXP's exponent
    bit bound. Calibrated by test_vm_cost_work's modular group.
    """
    la, lm = _limbs(a), _limbs(m)

    def q(lx):  # quotient limbs of dividing an lx-limb operand by m
        return lx - lm + 1 if lx >= lm else 1

    # MODEXP's base pays for all its limbs: the price cannot see how much
    # of m's width its value fills.
    if op == 0x83:
        lb = _limbs(b)
        return (la * lb + (la + lb) * lm + 16 * (q(la) + q(lb)) + 80 * lm) * 16
    if op == 0xf9:
        return (la * lm + 16 * la + 80 * lm + bits * (96 + 8 * lm * lm)) * 16
    return (la * lm + 4800 * lm + 320 * lm * lm) * 16


def _literal(ins: Instruction | None) -> int | None:
    if ins is None:
        return None
    if ins.data is not None:
        return int.from_bytes(ins.data, "little", signed=True) if len(ins.data) == 16 else None
    if ins.opcode == 0:
        return 0
    if ins.opcode == 0x4d:
        return -1
    if 0x4e <= ins.opcode <= 0x5d:
        return ins.opcode - 0x4d
    return None


def _multisig_counts(previous: Instruction | None,
                     before: Instruction | None) -> tuple[int, int] | None:
    """CHECKMULTISIG's (m, n) when they are constants: `<m> <n> c4`, the two
    instructions just before the opcode, with 1 <= m <= n <= 64."""
    n, m = _literal(previous), _literal(before)
    if n is None or m is None or not 1 <= m <= n <= MAX_CHECKMULTISIG_KEYS:
        return None
    return m, n


def _data_multisig_counts(previous: Instruction | None, before: Instruction | None,
                          earlier: Instruction | None) -> tuple[int, int] | None:
    """CHECKDATAMULTISIG's (m, n) when they are constants: `<m> <n> <algorithm>
    fd`, the three instructions just before the opcode. They are read only
    when the algorithm is a constant too, so that the two before it are the
    counts the opcode pops."""
    if _literal(previous) is None:
        return None
    return _multisig_counts(before, earlier)


def data_multisig_selector(algorithm: int | None, m: int | None) -> int:
    """CHECKDATAMULTISIG's price selector, as the node packs it: 128 x the
    algorithm (10 when it is not a constant profile 0..9) + m (0 when it is
    not a constant count 1..64)."""
    a = algorithm if algorithm is not None and 0 <= algorithm <= 9 else 10
    count = m if m is not None and 1 <= m <= MAX_CHECKMULTISIG_KEYS else 0
    return 128 * a + count


def _data_multisig_parts(selector: int | None) -> tuple[int | None, int]:
    """The algorithm a selector names (None if none) and the signatures paid
    for: m, or 64 when m is not a constant."""
    if selector is None:
        return None, MAX_CHECKMULTISIG_KEYS
    algorithm = selector // 128 if selector // 128 <= 9 else None
    m = selector % 128
    return algorithm, m if 1 <= m <= MAX_CHECKMULTISIG_KEYS else MAX_CHECKMULTISIG_KEYS


def data_signature_bound(op: int, selector: int | None, operands: Sequence[int]) -> int:
    """The signature bound that prices SHRINCS, as the node reads it from the
    operand bounds in pop order. CHECKDATASIG(VERIFY): algorithm, key,
    message, signature. CHECKDATAMULTISIG(VERIFY): algorithm, n, m, the keys,
    the message, the m signatures and the bitfield; each signature pays the
    price of the largest of the m bounds, and without a constant m every
    operand counts, at least the hard element limit."""
    if op not in (0xfd, 0xfe):
        return operands[3] if len(operands) > 3 else HARD_ELEMENT_BYTES
    m = selector % 128 if selector is not None and selector >= 0 else 0
    if m < 1 or m + 1 > len(operands):
        return max(max(operands, default=0), HARD_ELEMENT_BYTES)
    return max(operands[-1 - m:-1])


# Result width classes for assigned operations whose execution is outside this
# interpreter slice. This still selects conservative costs for their syntax.
NUMERIC = frozenset((0x78, 0x85, 0x8b, 0x8c, *range(0x98, 0xb5),
                     0xc8, 0xc9, 0xca, 0xcb, 0xcc, 0xcd,
                     0xd0, 0xd1, 0xd3, 0xd4, 0xd5, 0xd6, 0xd8, 0xda, 0xde,
                     0xe0, 0xe1, 0xe3, 0xe5, 0xe8, 0xe9, 0xea, 0xf1, 0xf5, 0xf6))
HASHES = frozenset((*range(0xb7, 0xbb), 0xbe, 0xbf, 0xc0, 0xc1, 0xc2, 0xc7,
                    0xce, 0xcf, 0xd2, 0xd7, 0xd9, 0xe2, 0xe4, 0xee, 0xef, 0xf2))
FIELD_READS = frozenset((0xdb, 0xdc, 0xe6, 0xe7, 0xf0))


def _cs_bytes(value: int) -> int:
    return 1 if value < 253 else 3 if value <= 0xFFFF else 5 if value <= 0xFFFFFFFF else 9


def _path_sizes(outputs: Sequence[Output]) -> tuple[int, ...]:
    widths: list[int] = []
    for output in outputs:
        for slot, path in enumerate(output.paths):
            encoded = 1 + len(path)
            if slot >= len(widths):
                widths.extend([0] * (slot + 1 - len(widths)))
            widths[slot] = max(widths[slot], encoded)
    return tuple(widths)


def _output_size(output: Output, context: InvocationContext) -> int:
    try:
        return len(encode_output(output, context.output_profile))
    except ValueError as exc:
        raise VMError("field-size output encoding") from exc


def derive_field_sizes(context: InvocationContext) -> dict[int, tuple[int, ...]]:
    """Serialized sizes for OUTPUTPATH and OUTPUTRECORD, from the transaction's
    own outputs.

    Path slots are ``1 + len(path)``, the bytes that opcode pushes. Empty path
    vectors mean no path exists. The fields of a spent coin (UTXOPATH,
    UTXOOUTPUT) are never derived: a script is charged before the coin it
    spends is looked up, so those two reads keep MAX_ELEMENT_BYTES.
    """
    if not isinstance(context, InvocationContext):
        raise TypeError("field sizes require an invocation context")
    return {
        0xe6: _path_sizes(context.outputs),
        0xe7: tuple(_output_size(output, context) for output in context.outputs),
    }


def _paths_uncovered(hint: tuple[int, ...], outputs: Sequence[Output]) -> bool:
    if not hint:
        return False
    widest = max(hint)
    for output in outputs:
        for slot, path in enumerate(output.paths):
            encoded = 1 + len(path)
            if widest < encoded or (slot < len(hint) and hint[slot] < encoded):
                return True
    return False


def bind_authenticated_field_sizes(
    field_sizes: Mapping[int, tuple[int, ...]] | None,
    context: InvocationContext | None,
    *,
    max_element_bytes: int | None = None,
) -> dict[int, tuple[int, ...]]:
    """Fill absent hints from ``context``. A larger hint stays; a smaller one errors.

    With no context the caller hints are returned unchanged. An empty map means
    the size pass keeps MAX_ELEMENT_BYTES. A derived size above the element cap
    is capped, which matches the size pass and cannot under-charge a push.
    """
    merged = {op: tuple(sizes) for op, sizes in (field_sizes or {}).items()}
    if context is None:
        return merged
    derived = derive_field_sizes(context)
    coins = tuple(item.coin for item in context.inputs if item.coin is not None)
    for op, hint in merged.items():
        if not hint or op == 0xf0:
            continue
        if op in (0xe7, 0xdc):
            expected = (derived[op] if op == 0xe7 else tuple(
                0 if item.coin is None else _output_size(item.coin, context)
                for item in context.inputs))
            if len(hint) != len(expected):
                raise VMError("field-size hint count")
            if any(got < need for got, need in zip(hint, expected)):
                raise VMError("field-size hint below authenticated field")
        elif op in (0xdb, 0xe6):
            sources = coins if op == 0xdb else context.outputs
            if _paths_uncovered(hint, sources):
                raise VMError("field-size hint below authenticated field")
    for op, sizes in derived.items():
        if not sizes or merged.get(op):
            continue
        if max_element_bytes is not None:
            sizes = tuple(min(size, max_element_bytes) for size in sizes)
        if sizes:
            merged[op] = sizes
    return merged


def static_size_cost(ast: tuple[Node, ...], profile: VMProfile, *,
                     initial_sizes: tuple[int, ...], script_length: int,
                     input_count: int, output_count: int,
                     field_sizes: Mapping[int, tuple[int, ...]] | None = None) -> SizeCharge:
    """Return P05 static cost and abstract exit state for an ordinary script.

    Cost functions receive `(operand_size_bounds, result_size_bounds)` and
    must be positive, monotone conservative upper bounds over those sizes.
    Missing field-size vectors fall back to MAX_ELEMENT_BYTES. This function
    does not read a transaction; bind_authenticated_field_sizes first when an
    invocation context is present.
    """
    limit = profile.max_element_bytes
    fields = field_sizes or {}
    if any(type(size) is not int or not 0 <= size <= limit for size in initial_sizes):
        raise ValueError("invalid initial size bounds")
    for op, sizes in fields.items():
        if op not in FIELD_READS or any(type(size) is not int or not 0 <= size <= limit for size in sizes):
            raise ValueError("invalid field-size vector")

    def charge(op: int, operands: tuple[int, ...], results: tuple[int, ...], *,
               enforce: bool = True, selector: int | None = None) -> int:
        if profile.approved_dynamic_pricing and op in (0xbd, 0xc6):
            amount = checkdatasig_charge(selector, SIG_ED25519, verify=op == 0xc6,
                                         sig=data_signature_bound(op, selector, operands))
        elif profile.approved_dynamic_pricing and op in (0xfd, 0xfe):
            # CHECKDATASIG(VERIFY)'s price for the algorithm, per signature.
            algorithm, repeats = _data_multisig_parts(selector)
            amount = checkdatasig_charge(algorithm, SIG_ED25519, verify=op == 0xfe,
                                         sig=data_signature_bound(op, selector, operands)) * repeats
        elif profile.approved_dynamic_pricing and op in (0xc0, 0xc1):
            amount = MERKLE_BASE
        elif profile.approved_dynamic_pricing and op == 0xb5:
            amount = WOTS_PK_BASE
        elif profile.approved_dynamic_pricing and op == 0xb6:
            amount = TWEAK_MERKLE_BASE
        elif profile.approved_dynamic_pricing and op in (0xf7, 0xf8):
            amount = bls_charge(op, selector)
        else:
            try:
                formula = profile.opcode_costs[op]
            except KeyError as exc:
                raise UnsupportedFeature(f"missing static charge for assigned opcode {op:02x}") from exc
            amount = formula(operands, results) if callable(formula) else formula
            if type(amount) is not int or amount <= 0:
                raise ValueError(f"invalid cost formula for {op:02x}")
        if op in (0xc4, 0xc5):
            # CHECKMULTISIG(VERIFY) pays its base once per signature: `selector` is
            # the constant m, and without one it pays for the most
            # signatures one instruction can check. A cost function is
            # asked for the base with no operands.
            repeats = (selector if selector is not None
                       and 1 <= selector <= MAX_CHECKMULTISIG_KEYS
                       else MAX_CHECKMULTISIG_KEYS)
            base = formula((), ()) if callable(formula) else formula
            amount += (repeats - 1) * base
        elif op in (0xfd, 0xfe) and not profile.approved_dynamic_pricing:
            # Under another schedule the base is paid once per signature.
            base = formula((), ()) if callable(formula) else formula
            amount += (_data_multisig_parts(selector)[1] - 1) * base
        elif op in (0xf7, 0xf8) and not profile.approved_dynamic_pricing:
            # Under another schedule the opcode's base is paid once per term
            # or pair, as CHECKMULTISIG's is per signature.
            base = formula((), ()) if callable(formula) else formula
            amount += (bls_count(op, selector) - 1) * base
        return _checked_cost(amount, U128_MAX) if enforce else amount

    def merkle_step(selector: int | None) -> int:
        if profile.approved_dynamic_pricing:
            return MERKLE_STEP.get(selector, max(MERKLE_STEP.values()))
        # Custom schedules derive step prices from their hash charges. A
        # tagged step uses 96 bytes, and an unknown selector can use any hash.
        tagged, pair, digest = (96,), (64,), (32,)
        options = (
            charge(0xba, tagged, digest),
            charge(0xba, pair, digest),
            charge(0xb8, pair, digest),
            charge(0xb9, pair, digest),
        )
        if selector is not None and 0 <= selector <= 3:
            return options[selector]
        return max(options)

    def merkle_steps(op: int, proof_bound: int | None) -> int:
        if op not in (0xc0, 0xc1):
            return 0
        cap = 64 if op == 0xc0 else 256
        if proof_bound is None:
            if op == 0xc0 and not profile.approved_dynamic_pricing:
                return cap
            proof_bound = limit
        return min(cap, proof_bound // 32)

    def add_merkle(op: int, base: int, selector: int | None,
                   proof_bound: int | None, *, enforce: bool) -> int:
        steps = merkle_steps(op, proof_bound)
        if steps == 0:
            return base
        extra = merkle_step(selector) * steps
        if not enforce:
            return base + extra
        return _checked_cost(base + extra, U128_MAX)

    def add_pq_cost(op: int, base: int, literal_params: int | None,
                    proof_bound: int | None, *, enforce: bool) -> int:
        if op == 0xb5:
            p = parse_wots_params(literal_params) if literal_params is not None else None
            steps = p.total_steps if p is not None else WOTS_PK_FALLBACK_STEPS
            if profile.approved_dynamic_pricing:
                step_cost = 2
            elif p is not None:
                step_cost = charge(0xb8 if p.hash_alg == 0 else 0xba, (64,), (32,))
            else:
                step_cost = max(charge(0xb8, (64,), (32,)), charge(0xba, (64,), (32,)))
            extra = step_cost * steps
        elif op == 0xb6:
            p = parse_tweak_merkle_params(literal_params) if literal_params is not None else None
            bound = limit if proof_bound is None else proof_bound
            if p is not None:
                steps = min(255, bound // p.n) + p.hash_leaf
                if profile.approved_dynamic_pricing:
                    step_cost = 4 if p.n == 32 else 2
                else:
                    in_bytes = 128 if p.n == 32 else 64
                    step_cost = charge(0xb8 if p.hash_alg == 0 else 0xba, (in_bytes,), (32,))
            else:
                steps = min(255, bound // 16) + 1
                if profile.approved_dynamic_pricing:
                    step_cost = 4
                else:
                    step_cost = max(charge(0xb8, (128,), (32,)), charge(0xba, (128,), (32,)))
            extra = step_cost * steps
        else:
            return base
        if not enforce:
            return base + extra
        return _checked_cost(base + extra, U128_MAX)

    def scan_cost(op: int) -> int:
        # ENFORCEOUTPUT: a flat charge per transaction output, also when exact.
        return profile.per_tx_output_cost * output_count if op == 0xeb else 0

    def price_selector(op: int, previous: Instruction | None,
                       before: Instruction | None,
                       earlier: Instruction | None = None) -> int | None:
        """The constant that sets the price of `op`: CHECKMULTISIG's m,
        CHECKDATAMULTISIG's algorithm and m, or under approved pricing the
        selector pushed just before."""
        if op in (0xc4, 0xc5):
            counts = _multisig_counts(previous, before)
            return counts[0] if counts else None
        if op in (0xfd, 0xfe):
            counts = _data_multisig_counts(previous, before, earlier)
            return data_multisig_selector(_literal(previous),
                                          counts[0] if counts else None)
        # The count of a BLS opcode prices it under every schedule.
        if op in (0xf7, 0xf8):
            return _literal(previous)
        return _literal(previous) if profile.approved_dynamic_pricing else None

    def worst_charge(op: int, *, enforce: bool, previous: Instruction | None = None,
                     before: Instruction | None = None,
                     earlier: Instruction | None = None) -> int:
        ops: tuple[int, ...] = (limit,) * 6
        if op in (0xc4, 0xc5):
            # Both counts, 64 keys, 64 signatures and the bitfield.
            ops = (limit,) * (2 * MAX_CHECKMULTISIG_KEYS + 3)
        if op in (0xfd, 0xfe):
            # The algorithm, both counts, 64 keys, the message, 64
            # signatures and the bitfield.
            ops = (limit,) * (2 * MAX_CHECKMULTISIG_KEYS + 5)
        if op == 0xf7:
            # The count, then a point and a scalar per term.
            ops = (limit,) * (2 * BLS_MSM_MAX_TERMS + 1)
        if op == 0xf8:
            # The count, then two points per pair.
            ops = (limit,) * (2 * BLS_PAIRING_MAX_PAIRS + 1)
        if op == 0xeb:
            # Claim, template, value, 16 roots, state root and output index.
            ops = (limit,) * 21
        if op == 0xc3:
            # STATEHASH: 64 items, the count, and their CompactSize framing.
            ops = (limit,) * 65 + (_cs_bytes(64) + 64 * _cs_bytes(limit),)
        if op in (0xa0, 0xa1, 0xa2, 0xb2, 0xb3, 0xb4):
            max_limbs = max(1, (min(limit, 1024) + 15) // 16)
            quad = max_limbs * max_limbs
            if quad > 1:
                ops = ops + ((quad - 1) * 16,)
        if op in (0x83, 0xf9, 0xfa):
            ops = ops + (modular_surcharge(op, limit, limit,
                                           8 * min(limit, MAX_NUMERIC_BYTES), limit),)
        selector = price_selector(op, previous, before, earlier)
        base = charge(op, ops, (limit,) * 4, enforce=enforce, selector=selector) + scan_cost(op)
        if enforce:
            base = _checked_cost(base, U128_MAX)
        base = add_merkle(op, base, selector, None, enforce=enforce)
        base = add_pq_cost(op, base, _literal(previous), None, enforce=enforce)
        if op == 0x7e and profile.approved_dynamic_pricing:
            base = base + roll_depth_cost(profile.max_stack_items)
            if enforce:
                base = _checked_cost(base, U128_MAX)
        return base

    def transfer(ins: Instruction, state: SizeState, previous: Instruction | None,
                 before: Instruction | None = None,
                 earlier: Instruction | None = None) -> tuple[SizeState, int]:
        op = ins.opcode
        if state.main is None:
            return UNKNOWN, worst_charge(op, enforce=True, previous=previous, before=before,
                                         earlier=earlier)
        main, alt = list(state.main), list(state.alt)
        operands: list[int] = []
        result: list[int] = []
        merkle_op: tuple[int, int | None, int] | None = None
        pq_op: tuple[int, int | None, int | None] | None = None
        roll_depth = 0

        def pop() -> int:
            if not main:
                raise IndexError
            size = main.pop()
            operands.append(size)
            return size

        def push(size: int) -> None:
            main.append(min(size, limit))
            result.append(min(size, limit))

        try:
            if ins.data is not None:
                push(len(ins.data))
            elif op == 0 or 0x4d <= op <= 0x5d:
                push(16)
            elif op == 0x60 or op == 0x66:
                pass
            elif op == 0x70:
                alt.append(pop())
            elif op == 0x71:
                if not alt: raise IndexError
                size = alt.pop()
                operands.append(size)
                push(size)
            elif op == 0x72:
                pop(); pop()
            elif op in (0x73, 0x74, 0x75):
                count, offset = {0x73: (2, 2), 0x74: (3, 3), 0x75: (2, 4)}[op]
                if len(main) < offset: raise IndexError
                for size in main[-offset:-offset+count or None].copy(): push(size)
            elif op in (0x76, 0x77):
                count = 6 if op == 0x76 else 4
                if len(main) < count: raise IndexError
                operands.extend(main[-count:])
                main[-count:] = main[-count+2:] + main[-count:-count+2]
            elif op == 0x78:
                push(16)
            elif op == 0x79:
                pop()
            elif op == 0x7a:
                if not main: raise IndexError
                operands.append(main[-1])
                push(main[-1])
            elif op == 0x7b:
                if len(main) < 2: raise IndexError
                operands.append(main.pop(-2))
            elif op == 0x7c:
                if len(main) < 2: raise IndexError
                operands.append(main[-2])
                push(main[-2])
            elif op in (0x7d, 0x7e):
                pop()
                index = _literal(previous)
                if index is not None and 0 <= index < len(main):
                    roll_depth = index
                    selected = main[-1-index]
                    operands.append(selected)
                    if op == 0x7d: push(selected)
                    else: push(main.pop(-1-index))
                else:
                    roll_depth = len(main) - 1 if main else 0
                    largest = max(main, default=limit)
                    operands.append(largest)
                    if op == 0x7d: push(largest)
                    else: main[:] = [largest] * len(main)
            elif op == 0x7f:
                if len(main) < 3: raise IndexError
                operands.extend(main[-3:])
                main[-3:] = main[-2:] + main[-3:-2]
            elif op == 0x80:
                if len(main) < 2: raise IndexError
                operands.extend(main[-2:])
                main[-2:] = main[-2:][::-1]
            elif op == 0x81:
                if len(main) < 2: raise IndexError
                a, b = main[-2:]
                operands.extend((a, b))
                main[-2:] = [b, a, b]
                result.append(b)
            elif op == 0x88:
                b, a = pop(), pop()
                push(a+b)
            elif op == 0x89:
                pop(); size = pop()
                push(size); push(size)
            elif op == 0x8a:
                pop(); pop()
                width = _literal(previous)
                push(width if width is not None and 0 <= width <= limit else limit)
            elif op == 0x8b:
                a = pop()
                push(min(max(a, MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES))
            elif op == 0x8c:
                if not main: raise IndexError
                operands.append(main[-1]); push(16)
            elif op == 0x8d:
                push(pop())
            elif op in (0x8e, 0x8f, 0x90, 0x93):
                b, a = pop(), pop()
                push(max(a,b))
                if op == 0x93: push(max(a,b))
            elif op in (0x91, 0x92):
                pop(); pop()
                if op == 0x91: push(16)
            elif op == 0x94:
                pop(); push(pop())
            elif op == 0x83:  # MULMOD: a b m -> (a*b) mod m
                m, b, a = pop(), pop(), pop()
                operands.append(modular_surcharge(op, a, m, b=b))
                push(min(max(m, MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES))
            elif op == 0xf9:  # MODEXP: base m e -> base^e mod m
                e, m, a = pop(), pop(), pop()
                # A constant exponent just before is priced at its bit length.
                literal = _literal(previous)
                bits = (max(literal, 0).bit_length() if literal is not None
                        else 8 * min(e, MAX_NUMERIC_BYTES))
                operands.append(modular_surcharge(op, a, m, bits))
                push(min(max(m, MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES))
            elif op == 0xfa:  # MODINV: a m -> a^-1 mod m
                m, a = pop(), pop()
                operands.append(modular_surcharge(op, a, m))
                push(min(max(m, MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES))
            elif op == 0x97:  # POPCOUNT: bytes -> N
                pop(); push(MIN_NUMERIC_BYTES)
            elif op == 0x95:
                pop(); pop()
                data_bound = pop()
                length = _literal(previous)
                if length is not None and 0 <= length <= limit:
                    push(min(length, data_bound))
                else:
                    push(data_bound)
            elif op == 0x96:
                pop(); pop()
                repl_bound = pop()
                data_bound = pop()
                length = _literal(previous)
                if length is not None and 0 <= length <= limit:
                    push(min(limit, max(0, data_bound - length) + repl_bound))
                else:
                    push(min(limit, data_bound + repl_bound))
            elif op in (*range(0x98, 0x9e), 0xb3, 0xb4):
                a = pop()
                clamped_a = min(max(a, MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES)
                if op in (0xb3, 0xb4):
                    limbs = max(1, (min(a, MAX_NUMERIC_BYTES) + 15) // 16)
                    if limbs > 1:
                        operands.append((limbs * limbs - 1) * 16)
                if op in (0x9c, 0x9d, 0xb3):
                    push(16)
                else:
                    push(clamped_a)
            elif op in (0x9e, 0x9f, 0xa0, 0xa1, 0xa2, 0xa3, *range(0xa4, 0xaf)):
                b, a = pop(), pop()
                clamped_a = min(max(a, MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES)
                clamped_b = min(max(b, MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES)
                if op in (0xa0, 0xa1, 0xa2):
                    limbs_a = max(1, (min(a, MAX_NUMERIC_BYTES) + 15) // 16)
                    limbs_b = max(1, (min(b, MAX_NUMERIC_BYTES) + 15) // 16)
                    quad = limbs_a * limbs_b
                    if quad > 1:
                        operands.append((quad - 1) * 16)
                if op == 0xa0:
                    # A product is as wide as it needs to be, up to the sum of
                    # its operands' widths; later instructions are charged by it.
                    push(min(MAX_MUL_BYTES, clamped_a + clamped_b))
                elif op == 0xa3:
                    push(clamped_a)
                elif op in (0x9e, 0x9f, 0xa1, 0xa2, 0xad, 0xae):
                    push(max(clamped_a, clamped_b))
                elif op != 0xa7:
                    push(16)
            elif op in (0xaf, 0xb0, 0xb1):
                pop()
                b, a = pop(), pop()
                if op == 0xaf:
                    push(16)
                else:
                    push(min(max(max(a, b), MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES))
                    push(16)
            elif op == 0xb2:
                b, a = pop(), pop()
                limbs_a = max(1, (min(a, MAX_NUMERIC_BYTES) + 15) // 16)
                limbs_b = max(1, (min(b, MAX_NUMERIC_BYTES) + 15) // 16)
                quad = limbs_a * limbs_b
                if quad > 1:
                    operands.append((quad - 1) * 16)
                w = min(max(max(a, b), MIN_NUMERIC_BYTES), MAX_NUMERIC_BYTES)
                push(w); push(w)
            elif op == 0xb5:
                for _ in range(5):
                    pop()
                lit = _literal(previous)
                p = parse_wots_params(lit) if lit is not None else None
                push(p.n if p is not None else 32)
                pq_op = (0xb5, lit, None)
            elif op == 0xb6:
                pop()  # params
                pop()  # adrs_base
                pop()  # pk_seed
                proof_bound = pop()  # auth_path
                pop()  # leaf
                lit = _literal(previous)
                p = parse_tweak_merkle_params(lit) if lit is not None else None
                push(p.n if p is not None else 32)
                pq_op = (0xb6, lit, proof_bound)
            elif op in HASHES:
                arity = {0xbf: 2, 0xc0: 3, 0xc1: 4, 0xc2: 1, 0xc7: 4,
                         0xd9: 2, 0xe4: 2}.get(op, 0 if op in (0xce, 0xcf, 0xf2) else 1)
                proof_bound = 0
                for index in range(arity):
                    operand = pop()
                    # Top is the selector; the next pop is the proof.
                    if op in (0xc0, 0xc1) and index == 1:
                        proof_bound = operand
                push(32)
                if op in (0xc0, 0xc1):
                    merkle_op = (op, _literal(previous), proof_bound)
            elif op == 0xeb:
                # Exact only for `<template push> <claim push> eb`: the template
                # then fixes how many operands are popped. Nothing is pushed.
                template = None
                if (previous is not None and previous.opcode <= 0x5d and before is not None
                        and before.data is not None and 1 <= before.opcode <= 0x4c):
                    from .output_template import TemplateError, parse_output_template
                    try:
                        template = parse_output_template(before.data)
                    except TemplateError:
                        template = None
                if template is None:
                    return UNKNOWN, worst_charge(op, enforce=True)
                pop(); pop()  # claim, template
                if template.value_mode == 3:
                    pop()
                for _ in range(bin(template.branch_stack_mask).count("1")):
                    pop()
                if template.state_mode == 2:
                    pop()
                if template.output_mode == 2:
                    pop()
            elif op == 0xc3:
                k = _literal(previous)
                if k is None or not 0 <= k <= 64:
                    return UNKNOWN, worst_charge(op, enforce=True)
                pop()
                framing = _cs_bytes(k)
                for _ in range(k):
                    framing += _cs_bytes(pop())
                operands.append(framing)
                push(32)
            elif op in (0xbb, 0xbc):
                pop(); pop()
                if op == 0xbb: push(16)
            elif op in (0xbd, 0xc6):
                pop(); pop(); pop(); pop()
                if op == 0xbd: push(16)
            elif op in (0xc4, 0xc5):
                counts = _multisig_counts(previous, before)
                if counts is None:
                    return UNKNOWN, worst_charge(op, enforce=True)
                # n, m, n keys, m signatures and the bitfield.
                for _ in range(counts[0] + counts[1] + 3):
                    pop()
                if op == 0xc4: push(16)
            elif op in (0xfd, 0xfe):
                counts = _data_multisig_counts(previous, before, earlier)
                if counts is None:
                    return UNKNOWN, worst_charge(op, enforce=True, previous=previous,
                                                 before=before, earlier=earlier)
                # The algorithm, n, m, n keys, the message, m signatures and
                # the bitfield.
                for _ in range(counts[0] + counts[1] + 5):
                    pop()
                if op == 0xfd: push(16)
            elif op in (0xf7, 0xf8):
                # N(k), then 2k operands; a 48-byte point or a Boolean out.
                k = _literal(previous)
                cap = BLS_MSM_MAX_TERMS if op == 0xf7 else BLS_PAIRING_MAX_PAIRS
                if k is None or not 1 <= k <= cap:
                    return UNKNOWN, worst_charge(op, enforce=True, previous=previous)
                for _ in range(2 * k + 1):
                    pop()
                push(48 if op == 0xf7 else 16)
            elif op == 0xdd:
                pop(); pop(); push(16)
            elif op == 0xec:
                pop(); push(16); push(16)
            elif op == 0xed:
                # STATEVERIFY: Hash32 -> empty; the root is charged at its bound.
                pop()
            elif op in (0xf3, 0xf4):
                # CHECKLOCKTIMEVERIFY, CHECKSEQUENCEVERIFY: N(kind) N(bound) -> empty.
                pop(); pop()
            elif op == 0xdf:
                # Any input's argument: bounded only by the element limit.
                pop(); pop(); pop(); push(limit)
            elif op == 0x86:
                # READCOIN: j field -> item. A literal field just before fixes
                # the item's size; any other field is bounded by the element
                # limit (field 10, the coin's output).
                field = _literal(previous)
                pop(); pop()
                if field in (0, 1, 4, 9, 12):
                    push(16)
                elif field in (2, 3, 5, 6, 7, 8, 11):
                    push(32)
                else:
                    push(limit)
            elif op in NUMERIC:
                # A conservative shape for supported future context operations.
                if op in (0xd1, 0xd3, 0xd4, 0xd5, 0xd6, 0xd8, 0xda, 0xde, 0xe0, 0xe1,
                          0xe3, 0xe5): pop()
                if op in (0xe8, 0xe9, 0xea): pop(); pop()
                push(16)
            elif op in FIELD_READS:
                # The literal is the top operand: input/output index for a
                # complete read, path slot for UTXOPATH/OUTPUTPATH. An in-range
                # constant uses that slot; anything else uses the widest hint.
                index = _literal(previous)
                for _ in range(2 if op in (0xdb, 0xe6) else 0 if op == 0xf0 else 1): pop()
                sizes = fields.get(op)
                if op == 0xf0:
                    size = script_length
                elif sizes and index is not None and 0 <= index < len(sizes):
                    size = sizes[index]
                else:
                    size = max(sizes) if sizes else limit
                push(size)
            else:
                return UNKNOWN, worst_charge(op, enforce=True)
        except IndexError:
            return UNKNOWN, worst_charge(op, enforce=True, previous=previous, before=before,
                                         earlier=earlier)
        selector = (price_selector(op, previous, before, earlier)
                    if op in (0xbd, 0xc4, 0xc5, 0xc6, 0xf7, 0xf8, 0xfd, 0xfe) else None)
        base = _checked_cost(charge(op, tuple(operands), tuple(result), selector=selector) +
                             scan_cost(op), U128_MAX)
        if merkle_op is not None:
            base = add_merkle(merkle_op[0], base, merkle_op[1], merkle_op[2], enforce=True)
        if pq_op is not None:
            base = add_pq_cost(pq_op[0], base, pq_op[1], pq_op[2], enforce=True)
        if op == 0x7e and profile.approved_dynamic_pricing:
            base = _checked_cost(base + roll_depth_cost(roll_depth), U128_MAX)
        return SizeState(tuple(main), tuple(alt)), base

    def sequence(nodes: tuple[Node, ...], state: SizeState, entries: tuple[SizeState, ...]) -> SizeCharge:
        current: SizeState | None = state
        exits: dict[int, SizeState] = {}
        total = 0
        worst_total = 0
        previous: Instruction | None = None
        before: Instruction | None = None
        earlier: Instruction | None = None
        for node in nodes:
            starting = current if current is not None else UNKNOWN
            if isinstance(node, Instruction):
                if node.opcode in (0x6b, 0x6d):
                    # BREAK pops the depth; COND_BREAK also pops its condition.
                    popped = 1 if node.opcode == 0x6b else 2
                    if starting.main is None or len(starting.main) < popped:
                        after = UNKNOWN
                    else:
                        after = SizeState(starting.main[:-popped], starting.alt)
                    literal = _literal(previous)
                    targets = (1,) if literal == 1 and entries else range(1, len(entries) + 1)
                    for depth in targets:
                        target = entries[-depth]
                        exit_state = after if _same_height(after, target) else UNKNOWN
                        exits[depth] = _merge(exits.get(depth), exit_state)
                    # The depth is charged at the bound of the entry it is popped from.
                    depth_size = starting.main[-1] if starting.main else limit
                    if node.opcode == 0x6b:
                        part = charge(node.opcode, (depth_size,), ())
                        current = None
                    else:
                        cond_size = (starting.main[-2] if starting.main is not None
                                     and len(starting.main) >= 2 else limit)
                        part = charge(node.opcode, (depth_size, cond_size), ())
                        # A false condition falls through.
                        current = after if current is not None else None
                elif node.opcode == 0x65:
                    next_state = (SizeState(starting.main[:-1], starting.alt)
                                  if starting.main is not None and starting.main else UNKNOWN)
                    part = charge(node.opcode, (starting.main[-1] if starting.main else limit,), ())
                    current = next_state if current is not None else None
                else:
                    next_state, part = transfer(node, starting, previous, before, earlier)
                    current = next_state if current is not None else None
                worst_part = worst_charge(node.opcode, enforce=False, previous=previous,
                                          before=before, earlier=earlier)
                earlier, before, previous = before, previous, node
            elif isinstance(node, Conditional):
                condition_size = starting.main[-1] if starting.main else limit
                arm_start = (SizeState(starting.main[:-1], starting.alt)
                             if starting.main is not None and starting.main else UNKNOWN)
                left = sequence(node.then_arm, arm_start, entries)
                right = sequence(node.else_arm, arm_start, entries)
                part = charge(node.opcode, (condition_size,), ()) + charge(0x64, (), ())
                if node.has_else: part += charge(0x63, (), ())
                part += max(left.cost, right.cost)
                worst_part = (charge(node.opcode, (limit,) * 6, (limit,) * 4, enforce=False) +
                              charge(0x64, (), (), enforce=False) +
                              (charge(0x63, (), (), enforce=False) if node.has_else else 0) +
                              max(left.worst_cost, right.worst_cost))
                current = _merge(left.state, right.state) if current is not None else None
                for source in (left.exits, right.exits):
                    for depth, exit_state in source.items():
                        exits[depth] = _merge(exits.get(depth), exit_state)
                previous = before = earlier = None
            else:
                loop_entry = starting
                loop_entry = (SizeState(starting.main[:-1], starting.alt)
                              if starting.main is not None and starting.main else UNKNOWN)
                bound = _loop_bound(previous, input_count, output_count)
                body_start = (SizeState(loop_entry.main + (16,), loop_entry.alt)
                              if loop_entry.main is not None else UNKNOWN)
                inner_entries = entries + (loop_entry,)
                body = sequence(node.body, body_start, inner_entries)
                local_break = body.exits.get(1)
                joined = _merge(body.state, local_break)
                if joined is not None and _same_height(joined, loop_entry):
                    widened = SizeState(tuple(limit if x > y else y for x, y in zip(joined.main, loop_entry.main)),
                                        tuple(limit if x > y else y for x, y in zip(joined.alt, loop_entry.alt)))
                    second_start = SizeState(widened.main + (16,), widened.alt)
                    second = sequence(node.body, second_start, inner_entries)
                    second_joined = _merge(second.state, second.exits.get(1))
                    if second_joined is not None and _same_height(second_joined, widened) and all(
                        x <= y for x, y in zip(second_joined.main + second_joined.alt,
                                                  widened.main + widened.alt)):
                        body = second
                        post = _merge(loop_entry, second_joined)
                    else:
                        body = SizeCharge(_checked_cost(second.worst_cost, U128_MAX), UNKNOWN,
                                          {depth: UNKNOWN for depth in second.exits}, second.worst_cost)
                        post = UNKNOWN
                elif joined is None:
                    post = _merge(loop_entry, local_break)
                else:
                    body = SizeCharge(_checked_cost(body.worst_cost, U128_MAX), UNKNOWN,
                                      {depth: UNKNOWN for depth in body.exits}, body.worst_cost)
                    post = UNKNOWN
                part = charge(node.opcode, (16,), ())
                iteration = _checked_cost(charge(0x6a, (), ()) + body.cost, U128_MAX)
                part = _checked_cost(part + _checked_cost(bound * iteration, U128_MAX), U128_MAX)
                worst_part = (charge(node.opcode, (limit,) * 6, (limit,) * 4, enforce=False) +
                              bound * (charge(0x6a, (), (), enforce=False) + body.worst_cost))
                current = post if current is not None else None
                for depth, exit_state in body.exits.items():
                    if depth > 1:
                        exits[depth-1] = _merge(exits.get(depth-1), exit_state)
                previous = before = earlier = None
            total = _checked_cost(total + part, U128_MAX)
            worst_total += worst_part
        return SizeCharge(total, current, exits, worst_total)

    result = sequence(ast, SizeState(initial_sizes, ()), ())
    _checked_cost(result.cost, profile.max_invocation_cost)
    return result
