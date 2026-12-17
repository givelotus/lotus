// Verdicts of the TypeScript VM for the node's SHRINCS differential test
// (src/lotus_v2/vm_test/differential_shrincs.py in lotusd). Reads lines
// `algorithm pubkey msg sig` (hex, `-` for empty; `algorithm` the raw stack
// element) and prints the four verdicts of test_lotus_shrincs --stdin: the
// verifier (1/0 for algorithm 7, 8 or 9, a 48-byte key and a 32-byte
// message, under the empty context; - otherwise), CHECKDATASIG (T/F/E),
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
const out = [];
for (const line of readFileSync(0, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const [algorithm, pk, msg, sig] = line.split(/\s+/).slice(0, 4).map((f) => (f === '-' ? new Uint8Array() : unhex(f)));
  const args = [sig, msg, pk, algorithm];
  const small = algorithm.length >= 16 && algorithm.length <= 1024 && algorithm[0] >= 7 && algorithm[0] <= 9
    && algorithm.subarray(1).every((b) => b === 0);
  const direct = small && pk.length === 48 && msg.length === 32
    ? (verifyShrincs(msg, sig, new Uint8Array(), pk, algorithm[0] - 7) ? '1' : '0') : '-';
  const plain = runs('bd794e', args) ? (runs('bd', args) ? 'T' : 'F') : 'E';
  const v = runs('c64e', args) ? 'O' : 'X';
  out.push(`${direct} ${plain} ${v} ${v}`);
}
process.stdout.write(out.join('\n') + '\n');
