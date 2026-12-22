// Verdicts of the TypeScript VM for the node's SHRINCS differential test
// (src/lotus_v2/vm_test/differential_shrincs.py in lotusd). Reads lines
// `alg pubkey msg sig` (hex, `-` for empty; `alg` the raw stack element)
// and prints the four verdicts of test_lotus_shrincs --stdin: the verifier
// (1/0, - for an operand it does not take), CHECKDATASIG (T/F/E),
// CHECKDATASIGVERIFY (O/X) twice (the TypeScript VM has no batch).
//
//   npm run build && node test/shrincs-stdin.mjs < cases
import { readFileSync } from 'node:fs';
import { unhex } from '../dist/compiler.js';
import { evaluateScript } from '../dist/vm.js';
import { verifyShrincs } from '../dist/shrincs.js';

const runs = (script, args) => {
  try { evaluateScript(unhex(script), args); return true; } catch { return false; }
};
const empty = new Uint8Array();
const out = [];
for (const line of readFileSync(0, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const [alg, pk, msg, sig] = line.split(/\s+/).slice(0, 4).map((f) => (f === '-' ? empty : unhex(f)));
  const args = [sig, msg, pk, alg];
  const small = alg.length >= 16 && alg.length <= 1024 && alg[0] >= 7 && alg[0] <= 9 && alg.subarray(1).every((b) => b === 0);
  const direct = small && pk.length === 48 ? (verifyShrincs(msg, sig, empty, pk, alg[0] - 7) ? '1' : '0') : '-';
  const plain = runs('bd794e', args) ? (runs('bd', args) ? 'T' : 'F') : 'E';
  const v = runs('c64e', args) ? 'O' : 'X';
  out.push(`${direct} ${plain} ${v} ${v}`);
}
process.stdout.write(out.join('\n') + '\n');
