"""L(tx) of a real transaction on the launch networks.

The rule, all of it: 2 cu for each wire byte of the transaction, plus the
static charge of every script it reveals. Both are read from the transaction
alone. The coins it spends play no part, so a node prices a transaction, and
checks its fee, before it looks any of them up; whether a revealed script is
the one its coin commits to is checked afterwards, when the script is run. A
node must reproduce `transaction_linear_cost` exactly.

Two kinds of witness are not VM scripts and are still charged from the input
alone:

- A spend witness with an empty script is the form that spends a legacy
  pay-to-key-hash coin. It is charged one signature check, the CHECKSIG
  charge.
- A script the VM cannot charge (it does not decode, or its charge is over the
  per-invocation cap) is charged its structural bytes only. Either it is the
  redeem script of a legacy pay-to-script-hash coin, which the VM never runs,
  or the transaction is rejected when the script is run.
"""

from __future__ import annotations

from . import resources as r
from .encoding import encode_output
from .signing import encode_transaction
from .vm import ASSIGNED, VMError, VMProfile, decode, success_scan
from .vm_cost import _path_sizes, static_size_cost

WIRE_BYTE = r.WIRE_BYTE
EMPTY_SCRIPT_CHARGE = r.SIG_BIP340


def approved_vm_profile(max_script_bytes: int = 10000, max_arguments: int = 65535,
                        max_element_bytes: int = 8192, max_stack_items: int = 1000,
                        max_altstack_items: int = 1000, max_vm_bytes: int = 65536,
                        max_ast_depth: int = 64,
                        max_invocation_cost: int = r.INVOCATION_CAP) -> VMProfile:
    """The approved opcode charges of `resources` as a VMProfile."""
    ops = r.recommended_opcodes()

    def price(op: int):
        # CHECKSIG; CHECKMULTISIG pays it once per signature. The VERIFY
        # forms are batched and pay the lower price.
        if op in (0xbb, 0xc4):
            return r.SIG_BIP340
        if op in (0xbc, 0xc5):
            return r.SIG_BIP340_VERIFY
        # The BLS opcodes: the charge per term or pair (their fixed charge
        # is added under approved pricing, vm_cost.charge).
        if op == 0xf7:
            return r.BLS_MSM_TERM
        if op == 0xf8:
            return r.BLS_PAIRING_PAIR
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


def field_sizes(tx, output_profile, max_element_bytes: int) -> dict[int, tuple[int, ...]]:
    """Sizes for the opcodes that read the transaction's own outputs
    (vm_cost.derive_field_sizes). A read of a spent coin, UTXOPATH or
    UTXOOUTPUT, has no entry and is charged at MAX_ELEMENT_BYTES."""
    derived = {
        0xe6: _path_sizes(tx.outputs),
        0xe7: tuple(len(encode_output(output, output_profile)) for output in tx.outputs),
    }
    return {op: tuple(min(size, max_element_bytes) for size in sizes)
            for op, sizes in derived.items() if sizes}


def static_invocation_charges(tx, vm: VMProfile, output_profile) -> list[int]:
    """Each input's static charge under `vm`, without running anything and
    without the coins the transaction spends."""
    fields = field_sizes(tx, output_profile, vm.max_element_bytes)
    charges = []
    for inp in tx.inputs:
        total = 0
        for w in inp.witnesses if inp.flags in (1, 3) else ():
            structural = vm.structural_byte_cost * len(w.script)
            if not w.script and inp.flags == 1:
                total += EMPTY_SCRIPT_CHARGE
                continue
            cost = structural
            try:
                if len(w.script) > vm.max_script_bytes or len(w.arguments) > vm.max_arguments:
                    raise VMError("invocation framing limit")
                sizes = tuple(map(len, w.arguments))
                initial = sizes + ((16,) if inp.flags == 3 else ())
                if (len(initial) > vm.max_stack_items
                        or any(size > vm.max_element_bytes for size in initial)
                        or sum(initial) > vm.max_vm_bytes):
                    raise VMError("initial stack limit")
                if not success_scan(w.script, vm):
                    cost += static_size_cost(
                        decode(w.script, vm), vm, initial_sizes=initial,
                        script_length=len(w.script), input_count=len(tx.inputs),
                        output_count=len(tx.outputs), field_sizes=fields).cost
                if cost > vm.max_invocation_cost:
                    raise VMError("static cost cap exceeded")
            except VMError:
                cost = structural  # not a script the VM will run
            total += cost
        charges.append(total)
    return charges


def transaction_linear_cost(tx, tx_profile, charges) -> int:
    """L(tx): WIRE_BYTE per encoded byte plus the inputs' static charges."""
    return WIRE_BYTE * len(encode_transaction(tx, tx_profile)) + sum(charges)
