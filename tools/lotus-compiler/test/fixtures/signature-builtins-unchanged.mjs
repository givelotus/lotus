// Contracts that do not call checksig_with, checkmultisig_with or
// checkdatamultisig, with fixed bindings: their artifacts must stay byte for
// byte what the compiler gave them before those builtins existed
// (test/signature-builtins-unchanged.test.mjs checks the SHA-256 of each).
// Regenerate the digests only with a compiler from before the builtins:
//   node test/fixtures/signature-builtins-unchanged.mjs DIST_DIR > test/fixtures/signature-builtins-unchanged.json
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const gallery = join(here, '..', '..', 'examples', 'gallery');
const read = (name) => readFileSync(join(gallery, name), 'utf8');
const owner3 = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
const owner4 = 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13';
const owner5 = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const digest = '5a'.repeat(32);
const p256 = '036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296';

const inline = (edition, optimizer, body) => `pragma edition "${edition}";${optimizer ? ` pragma optimizer "${optimizer}";` : ''}\n${body}`;
const sigBody = `contract S<pk1: PublicKey, pk2: PublicKey, pk3: PublicKey, pk: Bytes(33)> {
  function one(sig: Signature) { require(checksig(sig, pk1)); }
  function many(signers: Bytes(1), a: Signature, b: Signature) { require(checkmultisig(signers, a, b, pk1, pk2, pk3)); }
  function passkey(s: Bytes(64)) { require(checkdatasig(s, sha256(bytes32(sighash(0))), pk, 1)); }
  function count(a: Signature, b: Signature, c: Signature) {
    valid = 0;
    if checksig(a, pk1) { valid += 1; }
    if checksig(b, pk2) { valid += 1; }
    if checksig(c, pk3) { valid += 1; }
    require(valid >= 2);
  }
}`;
const sigBindings = { S: { pk1: owner3, pk2: owner4, pk3: owner5, pk: p256 } };
// A 2026.2-2026.4 helper named like a 2026.5 builtin keeps its meaning.
const helperBody = `function checksig_with(a: Int, b: Int, c: Int): Int { return a + b + c; }
function checkdatamultisig(a: Int): Int { return a * 2; }
contract H { function f(x: Int) { require(checksig_with(x, 1, 2) == checkdatamultisig(x)); } }`;

export const CASES = [
  ['payment', () => [read('payment.lotus'), { contract: 'Payment', bindings: { Payment: { owner: owner3 } } }]],
  ['two-key', () => [read('two-key.lotus'), { contract: 'TwoKey', bindings: { TwoKey: { alice: owner3, bob: owner4 } } }]],
  ['vault', () => [read('vault.lotus'), { contract: 'Vault', bindings: { Vault: { owner: owner3, guardian: owner4, recovery_height: '100' } } }]],
  ['hashlock', () => [read('hashlock.lotus'), { contract: 'Hashlock', bindings: { Hashlock: { digest } } }]],
  ['mldsa-wallet', () => [read('mldsa-wallet.lotus'), { contract: 'MlDsaWallet', bindings: { MlDsaWallet: { owner: '00'.repeat(1312) } } }]],
  ...['2026.2', '2026.3', '2026.4', '2026.5'].flatMap((edition) => [undefined, 'v1', 'v2'].map((optimizer) =>
    [`signatures ${edition} ${optimizer ?? 'default'}`, () => [inline(edition, optimizer, sigBody), { contract: 'S', bindings: sigBindings }]])),
  ...['2026.2', '2026.3', '2026.4'].map((edition) =>
    [`helpers named like builtins ${edition}`, () => [inline(edition, 'v2', helperBody), { contract: 'H', bindings: { H: {} } }]]),
];

export const artifactDigest = (artifact) => createHash('sha256').update(JSON.stringify(artifact)).digest('hex');

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = resolve(process.argv[2] ?? join(here, '..', '..', 'dist'));
  const { compileContract } = await import(join(dist, 'generic.js'));
  const out = {};
  for (const [name, make] of CASES) {
    const [source, options] = make();
    out[name] = artifactDigest(compileContract(source, options));
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}
