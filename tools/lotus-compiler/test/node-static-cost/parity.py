"""Exercise both Python implementations against the shared VM boundaries."""
import json
from pathlib import Path
import sys

sys.path[:0] = [sys.argv[1], str(Path(__file__).resolve().parents[2] / 'python')]
from lotus_v2_vm_cost import static_invocation_cu
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.signing import SigningError, TxProfile, decode_transaction
from lotus_v2_reference.vm import VMError, decode, evaluate, success_scan
from lotus_v2_reference.vm_cost import static_size_cost

cases = json.load(sys.stdin)
vm = approved_vm_profile()
try:
    decode_transaction(bytes.fromhex(cases['duplicateSpend']),
                       TxProfile(256, 256, 256, 10000, 65535, 8192, 64))
except SigningError as err:
    assert 'repeated outpoint' in str(err), err
else:
    raise AssertionError('duplicate spend accepted')

for case in cases['execution']:
    script = bytes.fromhex(case['op'] * case['repeat'] + '4e')
    try:
        evaluate(script, (bytes(case['width']),) * case['args'], vm)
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
