"""L(tx) of a real transaction under the approved P05 schedule.

`resources` prices a transaction from its shape, and gives the approved
opcode charges; `vm_cost` prices a script against a `VMProfile`. This module
joins them: the approved charges as a `VMProfile`, the shape of an encoded
transaction with its resolved coins, and the resulting linear cost. A node
must reproduce `transaction_linear_cost` exactly.

A spend of a legacy-bridge coin runs no VM script. P05 does not price the
bridge; it is charged one BIP340 check (`LEGACY_INPUT_CHARGE`).
"""

from __future__ import annotations

from . import resources as r
from .coin import CoinRecord
from .encoding import Output, encode_output
from .legacy import LegacyOutput, encode_coin_output
from .signing import _input_wire, encode_transaction
from .vm import ASSIGNED, VMProfile, decode, success_scan
from .vm_cost import _path_sizes, static_size_cost

LEGACY_INPUT_CHARGE = r.SIG_BIP340


def approved_vm_profile(max_script_bytes: int = 8192, max_arguments: int = 64,
                        max_element_bytes: int = 8192, max_stack_items: int = 1000,
                        max_altstack_items: int = 1000, max_vm_bytes: int = 1 << 20,
                        max_ast_depth: int = 64,
                        max_invocation_cost: int = r.INVOCATION_CAP) -> VMProfile:
    """The approved opcode charges of `resources` as a VMProfile."""
    ops = r.recommended_opcodes()

    def price(op: int):
        if op in (0xbb, 0xbc):  # CHECKSIG, CHECKSIGVERIFY
            return r.SIG_BIP340
        charge = ops.get(op, r.DEFAULT_OP)
        return lambda operands, results: charge.charge(operands, results)

    return VMProfile(
        max_script_bytes=max_script_bytes, max_arguments=max_arguments,
        max_element_bytes=max_element_bytes, max_stack_items=max_stack_items,
        max_altstack_items=max_altstack_items, max_vm_bytes=max_vm_bytes,
        max_ast_depth=max_ast_depth, max_invocation_cost=max_invocation_cost,
        structural_byte_cost=r.STRUCTURAL_BYTE,
        opcode_costs={op: price(op) for op in ASSIGNED},
        per_tx_output_cost=r.ENFORCE_PER_OUTPUT,
        approved_dynamic_pricing=True)


class _Sized:
    """An output or coin as resources.linear_cost reads it, from real bytes."""

    def __init__(self, length: int, coin_length: int, burn: bool = False):
        self.length, self.coin_length, self.burn = length, coin_length, burn


def coin_length(output) -> int:
    """Encoded length of the Coin holding `output`; every other field is fixed-width."""
    return len(CoinRecord(bytes(32), 0, output, 0, 0, False, 0).encode())


def sized(output) -> _Sized:
    burn = isinstance(output, Output) and bool(output.flags & 2)
    return _Sized(len(encode_coin_output(output)), 0 if burn else coin_length(output), burn)


def transaction_shape(tx, tx_profile, resolved, charges) -> r.TxShape:
    """The shape of `tx`. `resolved` and `charges` have one entry per input:
    the spent output (None unless the input is a spend) and the summed static
    charge of the input's invocations."""
    inputs = []
    for inp, coin, charge in zip(tx.inputs, resolved, charges, strict=True):
        if inp.flags == 2:
            item = r.InputShape(2, coinbase_data=len(inp.coinbase_data or b""))
        else:
            # The whole charge of the input rides on its first witness.
            witnesses = tuple(
                r.WitnessShape(len(w.script), len(w.siblings), tuple(map(len, w.arguments)),
                               charge if k == 0 else 0)
                for k, w in enumerate(inp.witnesses))
            item = (r.InputShape(1, witnesses, sized(coin)) if inp.flags == 1
                    else r.InputShape(3, witnesses))
        assert (item.core, item.full) == (len(_input_wire(inp, tx_profile, True)),
                                          len(_input_wire(inp, tx_profile, False)))
        inputs.append(item)
    result = r.TxShape("transaction", tuple(inputs), tuple(sized(o) for o in tx.outputs))
    assert result.wire == len(encode_transaction(tx, tx_profile))
    return result


def field_sizes(tx, resolved, output_profile, max_element_bytes: int) -> dict[int, tuple[int, ...]]:
    """Authenticated sizes for the field-reading opcodes, from the transaction
    and its resolved coins (vm_cost.derive_field_sizes, also covering a
    legacy coin, whose size is its coin wire and which has no paths)."""
    coins = [coin for inp, coin in zip(tx.inputs, resolved, strict=True) if inp.flags == 1]
    coin_sizes = tuple(len(encode_coin_output(coin)) if inp.flags == 1 else 0
                       for inp, coin in zip(tx.inputs, resolved))
    derived = {
        0xdb: _path_sizes([coin for coin in coins if isinstance(coin, Output)]),
        0xdc: coin_sizes,
        0xe6: _path_sizes(tx.outputs),
        0xe7: tuple(len(encode_output(output, output_profile)) for output in tx.outputs),
    }
    return {op: tuple(min(size, max_element_bytes) for size in sizes)
            for op, sizes in derived.items() if sizes}


def static_invocation_charges(tx, resolved, vm: VMProfile, output_profile) -> list[int]:
    """Each input's static charge under `vm`, without running anything: the
    size pass of every witness script, with field sizes read from the
    transaction and its resolved coins."""
    fields = field_sizes(tx, resolved, output_profile, vm.max_element_bytes)
    charges = []
    for inp, coin in zip(tx.inputs, resolved, strict=True):
        if inp.flags == 2:
            charges.append(0)
            continue
        if inp.flags == 1 and isinstance(coin, LegacyOutput):
            charges.append(LEGACY_INPUT_CHARGE)
            continue
        total = 0
        for w in inp.witnesses:
            if success_scan(w.script, vm):
                total += vm.structural_byte_cost * len(w.script)
                continue
            initial = tuple(map(len, w.arguments)) + ((16,) if inp.flags == 3 else ())
            cost = vm.structural_byte_cost * len(w.script) + static_size_cost(
                decode(w.script, vm), vm, initial_sizes=initial, script_length=len(w.script),
                input_count=len(tx.inputs), output_count=len(tx.outputs),
                field_sizes=fields).cost
            if cost > vm.max_invocation_cost:
                raise ValueError("static cost cap exceeded")
            total += cost
        charges.append(total)
    return charges


def transaction_linear_cost(tx, tx_profile, resolved, charges,
                            schedule: r.Schedule = r.APPROVED) -> int:
    return r.linear_cost(transaction_shape(tx, tx_profile, resolved, charges), schedule)
