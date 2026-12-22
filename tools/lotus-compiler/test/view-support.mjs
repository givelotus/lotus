// Test tooling for `view` functions: run what a view builds through the real
// compiled spending method in the reference VM, and run view scripts in the
// reference VM to compare with the wallet's evaluator.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encodeCallValue } from '../dist/call-runtime.js';
import { referencePython } from './support.mjs';

const hexOf = (bytes) => Buffer.from(bytes).toString('hex');

/** The reference VM (Python with blake3 and coincurve), or undefined. */
export function referenceVm() {
  return referencePython(['blake3', 'coincurve']);
}

function runPython(vm, script, input) {
  const runner = fileURLToPath(new URL(script, import.meta.url));
  const p = spawnSync(vm.python, [runner], {
    encoding: 'utf8', env: { ...process.env, PYTHONPATH: vm.reference }, input: JSON.stringify(input),
  });
  if (p.status !== 0) throw new Error(p.stderr);
  return JSON.parse(p.stdout);
}

/**
 * Each view script on its arguments in the reference VM. With `expect` (hex),
 * 'accepted' means the script's one result is exactly `expect`; without it,
 * 'accepted' means the script ran to one result. Returns [{ status, error? }].
 */
export function referenceViews(vm, cases) {
  return runPython(vm, 'view-reference.py', cases.map(c => ({ script: c.script, args: c.args.map(hexOf),
    ...(c.expect !== undefined ? { expect: c.expect } : {}) })));
}

/**
 * Executes `artifact`'s spending method `method` with named `values` on the one
 * contract input `coin`, against `outputs`, in the reference VM. Coins and
 * outputs are { flags, value, token_id, branches, paths }; `lock` is the raw
 * transaction lock. Returns { status: 'accepted' | 'rejected' | ..., error? }.
 */
export function runSpend(vm, { artifact, method, values, coin, outputs, lock = 0 }) {
  const m = artifact.methods.find(x => x.name === method);
  if (!m) throw new Error(`no method ${method}`);
  const args = m.args.map(a => hexOf(encodeCallValue(a.type, values[a.name])));
  return runPython(vm, 'cabi04-reference.py', {
    script: m.scriptHex, proof: m.proof, args,
    lock,
    inputs: [{ coin, script: m.scriptHex, proof: m.proof, args }],
    outputs,
  });
}

/** A coin or output paying to `root` alone. */
export function under(root, value, tokenId = null) {
  return { flags: tokenId ? 1 : 0, value: Number(value), token_id: tokenId, branches: [root], paths: [[0]] };
}

/** The raw P01 lock for "valid from block `height`". */
export function heightLock(height) {
  return (Number(height) * 256) + 1;
}
