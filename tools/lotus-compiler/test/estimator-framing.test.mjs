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
