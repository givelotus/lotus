// Regenerates test/fixtures/v2/blake3.json from @noble/hashes, an independent
// BLAKE3 implementation already pinned by tools/lotus-v2-compiler.
//
//   node sdk/dart/tool/v2_vectors/blake3.mjs > sdk/dart/test/fixtures/v2/blake3.json
//
// LOTUS_V2_COMPILER overrides the compiler checkout (default: this repository's
// tools/lotus-v2-compiler, after `npm ci` there).
//
// Inputs follow the official BLAKE3 test-vector pattern: byte i is i % 251.
import { compilerModule } from './compiler_path.mjs';
const { blake3 } = await compilerModule('node_modules/@noble/hashes/esm/blake3.js');

const lengths = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 63, 64, 65, 127, 128, 129, 1023, 1024, 1025,
  2048, 2049, 3072, 3073, 4096, 4097, 5120, 5121, 6144, 6145, 7168, 7169,
  8192, 8193, 16384, 31744, 102400,
];
const hex = (b) => Buffer.from(b).toString('hex');
const cases = lengths.map((length) => {
  const input = Uint8Array.from({ length }, (_, i) => i % 251);
  return { length, hash: hex(blake3(input)) };
});
console.log(JSON.stringify({ source: '@noble/hashes 1.8.0 blake3', pattern: 'i % 251', cases }, null, 2));
