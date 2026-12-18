"""Exercise both Python implementations against the shared VM boundaries."""
from dataclasses import replace
import json
from pathlib import Path
import sys

sys.path[:0] = [sys.argv[1], str(Path(__file__).resolve().parents[2] / 'python')]
from lotus_v2_vm_cost import static_invocation_cu
from lotus_v2_reference.approved_cost import approved_vm_profile, static_invocation_charges
from lotus_v2_reference.encoding import Output, Profile as OutputProfile
from lotus_v2_reference.signing import SigningError, TxProfile, decode_transaction
from lotus_v2_reference.vm import VMError, decode, evaluate, success_scan
from lotus_v2_reference.vm_cost import static_size_cost

cases = json.load(sys.stdin)
vm = approved_vm_profile()
profile = TxProfile(256, 256, 256, 10000, 65535, 8192, 64)
draft = decode_transaction(bytes.fromhex(cases['zeroOutput']), profile)
assert not draft.outputs
output = Output(0, 1, None, (bytes([2]) * 32,), ((0,),))
try:
    decode_transaction(bytes.fromhex(cases['duplicateSpend']), profile)
except SigningError as err:
    assert 'repeated outpoint' in str(err), err
else:
    raise AssertionError('duplicate spend accepted')

for case in cases['execution']:
    script = bytes.fromhex(case['op'] * case['repeat'] + '4e')
    if not case['args']:
        cases['static'].append(dict(script=script.hex(), sizes=[], inputs=1, outputs=1,
                                    cu=case['transactionCu'] if case['valid'] else None))
    args = (bytes(case['width']),) * case['args']
    witness = replace(draft.inputs[0].witnesses[0], script=script, arguments=args)
    spend = replace(draft.inputs[0], witnesses=(witness,))
    tx = replace(draft, inputs=(spend,), outputs=(output,))
    assert static_invocation_charges(tx, vm, OutputProfile(4, 6, 227, 8192)) == [case['transactionCu']], case
    try:
        evaluate(script, args, vm)
    except VMError:
        assert not case['valid'], case
    else:
        assert case['valid'], case


def reference(script, sizes, inputs, outputs, fields):
    if success_scan(script, vm):
        return len(script)
    return len(script) + static_size_cost(
        decode(script, vm), vm, initial_sizes=tuple(sizes), script_length=len(script),
        input_count=inputs, output_count=outputs, field_sizes=fields).cost


for case in cases['static']:
    fields = {int(k): tuple(v) for k, v in case.get('fields', {}).items()}
    for price in (reference, static_invocation_cu):
        try:
            actual = price(bytes.fromhex(case['script']), case['sizes'],
                           case['inputs'], case['outputs'], fields)
        except ValueError:
            if case['cu'] is not None:
                raise
        else:
            assert actual == case['cu'], (price.__name__, case, actual)
