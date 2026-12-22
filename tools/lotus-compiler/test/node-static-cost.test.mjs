// The static charge of every script in fixtures/node-static-cost.json, as the
// node's size pass gives it (test/node-static-cost/generate.mjs), from each of
// this repository's estimators: the TypeScript one, its Python copy, and the
// reference. sdk/dart/test/v2/vm_cost_node_vectors_test.dart checks the Dart one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { pythonWith, referencePython } from './support.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { vectors } = JSON.parse(readFileSync(join(here, 'fixtures', 'node-static-cost.json'), 'utf8'));

function mismatches(charges) {
  const wrong = [];
  vectors.forEach(([script, sizes, inputs, outputs, expected], i) => {
    if (String(charges[i]) !== String(expected)) wrong.push(`${script} [${sizes}] ${inputs}/${outputs}: ${charges[i]}, node ${expected}`);
  });
  return wrong;
}

test('the node vectors cover MUL across operand widths and chained MUL', () => {
  assert.ok(vectors.length > 9000);
  const mulPairs = new Set(vectors.filter(([s]) => s === 'a0b3').map(([, z]) => z.join(',')));
  for (let a = 1; a <= 64; a++) for (let b = 1; b <= 64; b++) assert.ok(mulPairs.has(`${a},${b}`), `MUL ${a}x${b}`);
  for (let k = 2; k <= 5; k++) assert.ok(vectors.some(([s]) => s === 'a0'.repeat(k - 1) + 'b3'), `MUL chain ${k}`);
});

test('the TypeScript size pass charges what the node charges', () => {
  const charges = vectors.map(([s, z, i, o]) => staticInvocationCu(Buffer.from(s, 'hex'), z, i, o));
  assert.deepEqual(mismatches(charges), []);
});

// 16-byte operands: the node gives the product 32 bytes and charges what
// follows by that width.
test('a product of two 16-byte numbers is 32 bytes wide', () => {
  const cu = (hex, sizes) => staticInvocationCu(Buffer.from(hex, 'hex'), sizes, 1, 1);
  // 2 script bytes; MUL 2 + ceil(7 * (16 + 16) / 1024 + 7 * 32 / 1024) = 3; LOG of
  // two limbs, 3 + ceil((175 * (32 + 48) + 16) / 1024) = 17. A 16-byte product
  // would make LOG 6 and the total 11.
  assert.equal(cu('a0b3', [16, 16]), 22n);
  assert.equal(cu('a0b3', [1, 1]), 22n);
});

function runPython(python, path, module, call) {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path)})
${module}
out = []
for s, z, i, o, _ in json.load(sys.stdin):
    try:
        out.append(str(${call}))
    except Exception as e:
        out.append("error: " + type(e).__name__)
print(json.dumps(out))
`;
  const run = spawnSync(python, ['-c', code], { input: JSON.stringify(vectors), encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('the Python size pass charges what the node charges', (t) => {
  const python = pythonWith();
  if (!python) return t.skip('set LOTUS_V2_PYTHON to a Python 3');
  const charges = runPython(python, join(here, '..', 'python'), 'from lotus_v2_vm_cost import static_invocation_cu',
    'static_invocation_cu(bytes.fromhex(s), z, i, o)');
  assert.deepEqual(mismatches(charges), []);
});

test('the reference size pass charges what the node charges', (t) => {
  const found = referencePython();
  if (!found) return t.skip('set LOTUS_V2_PYTHON to a Python with the reference requirements');
  const charges = runPython(found.python, found.reference, `
from lotus_v2_reference.approved_cost import approved_vm_profile
from lotus_v2_reference.vm import decode, success_scan
from lotus_v2_reference.vm_cost import static_size_cost
vm = approved_vm_profile(max_invocation_cost=1 << 40)
def charge(s, z, i, o):
    b = bytes.fromhex(s)
    assert not success_scan(b, vm)
    return len(b) + static_size_cost(decode(b, vm), vm, initial_sizes=tuple(z), script_length=len(b),
                                     input_count=i, output_count=o).cost`, 'charge(s, z, i, o)');
  assert.deepEqual(mismatches(charges), []);
});
