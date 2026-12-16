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

export function galleryArtifacts() {
  const vk = JSON.parse(read('bls12-381/groth16-fixture.json')).vk;
  return {
    groth16: compileContract(read('bls12-381/groth16-verifier.lotus'), { contract: 'Groth16Verifier', bindings: { Groth16Verifier: {
      alpha: vk.alpha_g1, beta: vk.beta_g2, gamma: vk.gamma_g2, delta: vk.delta_g2, ic0: vk.ic[0], ic1: vk.ic[1] } } }),
    mldsa: compileContract(read('mldsa-wallet.lotus'), { contract: 'MlDsaWallet', bindings: { MlDsaWallet: { owner: '00'.repeat(1312) } } }),
    rsa: compileContract(read('rsa-signer.lotus'), { contract: 'RsaSigner', bindings: { RsaSigner: { modulus: 'c5'.repeat(256) + '00' } } }),
    shrincs: compileContract(read('shrincs-wallet.lotus'), { contract: 'ShrincsWallet', bindings: { ShrincsWallet: { owner: '00'.repeat(48) } } }),
  };
}

export function galleryCalls() {
  const a = galleryArtifacts();
  const at = (art, sizes) => ({ scriptHex: art.methods[0].scriptHex, sizes, inputs: 3, outputs: 3 });
  return [at(a.groth16, [48, 96, 48, 32]), at(a.mldsa, [2420]), at(a.rsa, [1024]), at(a.rsa, [257]), at(a.shrincs, [5777])];
}
