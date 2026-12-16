// Verdicts of the TypeScript VM for the node's SHRINCS differential test
// (src/lotus_v2/vm_test/differential_shrincs.py in lotusd). Reads lines
// `mode pubkey msg ctx sig` (hex, `-` for empty; `mode` the raw stack
// element) and prints the four verdicts of test_lotus_shrincs --stdin: the
// verifier (1/0, - for an operand it does not take), CHECKSHRINCS (T/F/E),
// CHECKSHRINCSVERIFY (O/X) twice (the TypeScript VM has no batch).
//
//   npm run build && node test/shrincs-stdin.mjs < cases
import { readFileSync } from 'node:fs';
import { unhex } from '../dist/compiler.js';
import { evaluateScript } from '../dist/vm.js';
import { verifyShrincs } from '../dist/shrincs.js';

const runs = (script, args) => {
  try { evaluateScript(unhex(script), args); return true; } catch { return false; }
};
const out = [];
for (const line of readFileSync(0, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const [mode, pk, msg, ctx, sig] = line.split(/\s+/).slice(0, 5).map((f) => (f === '-' ? new Uint8Array() : unhex(f)));
  const args = [sig, msg, ctx, pk, mode];
  const small = mode.length >= 16 && mode.length <= 1024 && mode[0] <= 2 && mode.subarray(1).every((b) => b === 0);
  const direct = small && pk.length === 48 && ctx.length <= 255 ? (verifyShrincs(msg, sig, ctx, pk, mode[0]) ? '1' : '0') : '-';
  const plain = runs('fb794e', args) ? (runs('fb', args) ? 'T' : 'F') : 'E';
  const v = runs('fc4e', args) ? 'O' : 'X';
  out.push(`${direct} ${plain} ${v} ${v}`);
}
process.stdout.write(out.join('\n') + '\n');
