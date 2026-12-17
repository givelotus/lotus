import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { pythonWith } from './support.mjs';

const cases = [
  ['5e', 1], ['ff00', 2], ['615e6cff', 4], ['015e', 4], ['4c00', 3],
  ['006c5e', null], ['ff', null], ['0201', null], ['4c', null],
  ['4c01aa', null], ['4cfd4c00' + '00'.repeat(76), null],
  ['4cfd01', null], ['4c4c' + '00'.repeat(75), null],
  ['6969696a6a6a', null], ['61'.repeat(65) + '64'.repeat(65), null],
];

test('TypeScript scans for automatic success before checking structure', () => {
  for (const [hex, expected] of cases) {
    const charge = () => staticInvocationCu(Buffer.from(hex, 'hex'), [], 1, 1);
    if (expected === null) assert.throws(charge, Error, hex);
    else assert.equal(charge(), BigInt(expected), hex);
  }
});

const python = pythonWith();
test('Python scans for automatic success before checking structure', { skip: !python }, () => {
  execFileSync(python, ['-c', `
import json, sys
from python.lotus_v2_vm_cost import static_invocation_cu
for script, expected in json.load(sys.stdin):
    try:
        charge = static_invocation_cu(bytes.fromhex(script), [], 1, 1)
    except ValueError:
        charge = None
    assert charge == expected, (script, charge, expected)
`], { input: JSON.stringify(cases) });
});

test('ENUMERATE charges the count at its numeric size bound', () => {
  const script = Buffer.from('69796a4e', 'hex');
  for (const size of [16, 512, 1024, 8192]) {
    assert.equal(staticInvocationCu(script, [size], 1, 1), 776n);
  }
  // An empty element distinguishes a zero bound from a fixed positive size
  // even under whole-KiB pricing. Execution rejects it as a number.
  assert.equal(staticInvocationCu(script, [0], 1, 1), 775n);
  assert.equal(staticInvocationCu(script, [], 1, 1), 21079n);
});

test('Python passes the bounded count to ENUMERATE pricing', { skip: !python }, () => {
  execFileSync(python, ['-c', `
from unittest.mock import patch
from python import lotus_v2_vm_cost as vm
for sizes, expected in [([16], 16), ([512], 512), ([1024], 1024), ([8192], 1024), ([], 1024)]:
    with patch.object(vm, "_charge", wraps=vm._charge) as charge:
        vm.static_invocation_cu(bytes.fromhex("69796a4e"), sizes, 1, 1)
        charge.assert_any_call(0x69, [expected], [])
`]);
});
