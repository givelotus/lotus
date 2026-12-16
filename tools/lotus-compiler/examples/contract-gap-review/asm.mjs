// Minimal assembler and runner for raw Lotus VM scripts, used where the
// language cannot express a contract. Runs in the compiler's TypeScript VM
// (dist/vm.js) and prices with its static cost model (dist/vm-cost.js).
import { readFileSync } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { vmNumber } from '../../dist/vm.js';

// The compiler's VM caps scripts at 8,192 bytes; the node's consensus profile
// allows 10,000 (validation.cpp NodeV2VmProfile). Raw experiments run on a
// generated copy of the built VM with the node's script and argument limits.
const vmSrc = readFileSync(new URL('../../dist/vm.js', import.meta.url), 'utf8')
  .replace('export const MAX_SCRIPT_BYTES = 8192;', 'export const MAX_SCRIPT_BYTES = 10000;')
  .replace('export const MAX_ARGUMENTS = 64;', 'export const MAX_ARGUMENTS = 65535;');
writeFileSync(new URL('../../dist/vm-node-limits.js', import.meta.url), vmSrc);
const { evaluateScript } = await import('../../dist/vm-node-limits.js');
import { staticInvocationCu } from '../../dist/vm-cost.js';

const registry = JSON.parse(readFileSync(new URL('../../../../docs/lotus/tools/opcodes.json', import.meta.url), 'utf8'));
export const OP = Object.fromEntries(registry.opcodes.map((o) => [o.name, parseInt(o.byte, 16)]));

export function push(data) {
  const n = data.length;
  if (n >= 1 && n <= 75) return [n, ...data];
  if (n === 0) return [0x4c, 0];
  if (n < 253) return [0x4c, n, ...data];
  return [0x4c, 0xfd, n & 255, n >> 8, ...data];
}

// num(x): canonical numeric push (constant opcode when 0..16 or -1).
export function num(x) {
  x = BigInt(x);
  if (x === 0n) return [OP.ZERO];
  if (x === -1n) return [OP.NEGATIVE_ONE];
  if (x >= 1n && x <= 16n) return [OP.ONE + Number(x) - 1];
  return push(vmNumber(x));
}

// asm`...`-style: an array of op names, numbers (BigInt or {n}), byte arrays.
export function asm(parts) {
  const out = [];
  for (const p of parts) {
    if (typeof p === 'string') {
      if (!(p in OP)) throw new Error(`unknown opcode ${p}`);
      out.push(OP[p]);
    } else if (typeof p === 'bigint' || typeof p === 'number') out.push(...num(p));
    else if (p instanceof Uint8Array) out.push(...push(p));
    else if (Array.isArray(p)) out.push(...asm(p));
    else throw new Error(`bad asm part ${p}`);
  }
  return Uint8Array.from(out);
}

export function cost(script, args, inputCount = 1, outputCount = 1, fields = {}) {
  return Number(staticInvocationCu(script, args.map((a) => a.length), inputCount, outputCount, fields));
}

export function run(script, args, options = {}) {
  try {
    const r = evaluateScript(script, args, options);
    return { ok: r.success, cu: Number(r.chargedCost), automatic: r.automatic, stack: r.stack };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
