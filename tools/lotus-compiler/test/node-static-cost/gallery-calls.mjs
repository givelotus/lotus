// Gallery methods that use the BLS, ML-DSA and modular builtins, compiled
// with fixed bindings, with the argument sizes a client prices them at:
// shared by generate.mjs (which asks the node for their charge) and
// client.test.mjs (which checks the client's estimate against it).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileContract } from '../../dist/generic.js';

const gallery = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'examples', 'gallery');
const read = (name) => readFileSync(join(gallery, name), 'utf8');

// Three P-256 public keys (SEC1 compressed) of the secrets 1, 2 and 3.
export const P256_SECRETS = ['01', '02', '03'].map((b) => '00'.repeat(31) + b);
export const P256_KEYS = {
  k1: '036b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296',
  k2: '037cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978',
  k3: '025ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c',
};

export function galleryArtifacts() {
  const vk = JSON.parse(read('bls12-381/groth16-fixture.json')).vk;
  return {
    groth16: compileContract(read('bls12-381/groth16-verifier.lotus'), { contract: 'Groth16Verifier', bindings: { Groth16Verifier: {
      alpha: vk.alpha_g1, beta: vk.beta_g2, gamma: vk.gamma_g2, delta: vk.delta_g2, ic0: vk.ic[0], ic1: vk.ic[1] } } }),
    mldsa: compileContract(read('mldsa-wallet.lotus'), { contract: 'MlDsaWallet', bindings: { MlDsaWallet: { owner: '00'.repeat(1312) } } }),
    rsa: compileContract(read('rsa-signer.lotus'), { contract: 'RsaSigner', bindings: { RsaSigner: { modulus: 'c5'.repeat(256) + '00' } } }),
    shrincs: compileContract(read('shrincs-wallet.lotus'), { contract: 'ShrincsWallet', bindings: { ShrincsWallet: { owner: '00'.repeat(48) } } }),
    p256Multisig: compileContract(read('p256-multisig.lotus'), { contract: 'P256Multisig', bindings: { P256Multisig: P256_KEYS } }),
    mldsaMultisig: compileContract(read('mldsa-multisig.lotus'), { contract: 'MlDsaMultisig', bindings: { MlDsaMultisig: {
      k1: '01'.repeat(1312), k2: '02'.repeat(1312), k3: '03'.repeat(1312) } } }),
    hybrid: compileContract(read('hybrid-wallet.lotus'), { contract: 'HybridWallet', bindings: { HybridWallet: {
      classical: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', quantum: '04'.repeat(2592) } } }),
  };
}

export function galleryCalls() {
  const a = galleryArtifacts();
  const at = (art, sizes) => ({ scriptHex: art.methods[0].scriptHex, sizes, inputs: 3, outputs: 3 });
  return [at(a.groth16, [48, 96, 48, 32]), at(a.mldsa, [2420]), at(a.rsa, [1024]), at(a.rsa, [257]), at(a.shrincs, [5777]),
    at(a.p256Multisig, [1, 64, 64]), at(a.mldsaMultisig, [1, 2420, 2420]), at(a.hybrid, [64, 4627])];
}
