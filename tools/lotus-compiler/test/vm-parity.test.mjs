import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { decodeTransaction, evaluateScript } from '../dist/vm.js';
import { staticInvocationCu } from '../dist/vm-cost.js';
import { referencePython } from './support.mjs';

const cases = JSON.parse(readFileSync(new URL('./fixtures/vm-parity.json', import.meta.url)));
const staticCases = [...cases.static];
for (const { op, repeat, args, valid, transactionCu } of cases.execution) {
  if (args === 0) staticCases.push({ script: op.repeat(repeat) + '4e', sizes: [], inputs: 1,
    outputs: 1, cu: valid ? transactionCu : null });
}
const hex = s => Buffer.from(s, 'hex');

test('compiler matches transaction and invocation boundaries', () => {
  assert.deepEqual(decodeTransaction(hex(cases.zeroOutput)).outputs, []);
  assert.throws(() => decodeTransaction(hex(cases.duplicateSpend)), /repeated outpoint/);
  for (const t of cases.execution) {
    const run = () => evaluateScript(hex(t.op.repeat(t.repeat) + '4e'), Array(t.args).fill(Buffer.alloc(t.width)));
    if (t.valid) run();
    else assert.throws(run, /stack|script exceeds/);
  }
});

test('compiler prices and scan errors match the node', () => {
  for (const t of staticCases) {
    const price = () => staticInvocationCu(hex(t.script), t.sizes, t.inputs, t.outputs, t.fields);
    if (t.cu === null) assert.throws(price, Error, t.script);
    else assert.equal(price(), BigInt(t.cu), t.script);
  }
});

test('Python estimators and reference match the same cases', t => {
  const ref = referencePython();
  if (!ref) return t.skip('Python reference dependencies unavailable');
  execFileSync(ref.python, ['test/node-static-cost/parity.py', ref.reference], {
    input: JSON.stringify(cases),
  });
});

// Supply the executable built following generate.mjs to check the fixture itself.
test('node reproduces the shared prices and scan errors', { skip: !process.env.LOTUS_COST_HARNESS }, () => {
  const input = staticCases.map(t => [
    t.script, t.sizes.join(',') || '-', t.inputs, t.outputs, t.fields?.[0xe7]?.[0] ?? '',
  ].join(' ')).join('\n');
  const lines = execFileSync(process.env.LOTUS_COST_HARNESS, [], { input, encoding: 'utf8' }).trim().split('\n');
  assert.equal(lines.length, staticCases.length);
  staticCases.forEach(({ script, cu }, i) => {
    if (cu === null) assert.match(lines[i], /^ERR /, script);
    else assert.equal(lines[i] === 'AUTO' ? script.length / 2 : Number(lines[i]), cu, script);
  });
});

test('node decodes wires, runs scripts and prices whole witnesses', { skip: !process.env.LOTUS_COST_HARNESS }, () => {
  const input = [`wire ${cases.zeroOutput}`, `wire ${cases.duplicateSpend}`];
  const expected = ['outputs 0', 'ERR repeated outpoint'];
  for (const t of cases.execution) {
    input.push(`run ${t.op.repeat(t.repeat)}4e ${Array(t.args).fill(t.width).join(',') || '-'} 1 1`);
    expected.push(`${t.valid ? 'valid' : 'invalid'} ${t.transactionCu}`);
  }
  const output = execFileSync(process.env.LOTUS_COST_HARNESS, [], {
    input: input.join('\n'), encoding: 'utf8',
  });
  assert.deepEqual(output.trim().split('\n'), expected);
});
