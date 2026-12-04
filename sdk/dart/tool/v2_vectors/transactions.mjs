// Regenerates the shared sdk/fixtures/vase-v2-regtest/v2_transactions.json with the compiler's
// independent transaction runtime (tools/lotus-v2-compiler
// dist/transaction-runtime.js) and @noble/curves BIP340.
//
//   node sdk/dart/tool/v2_vectors/transactions.mjs > sdk/fixtures/vase-v2-regtest/v2_transactions.json
//
// The scenarios are keyhash (address type 1) payments: each input reveals
// `7a ba 20 <BLAKE3(xonly)> 92 bb` and its arguments are [signature, xonly].
// Secrets are small public test scalars and auxiliary randomness is zero, so
// every byte is reproducible. Never reuse these keys for value.
import { compilerModule } from './compiler_path.mjs';

const { prepareTransactionCall, finalizeTransactionCall } = await compilerModule('dist/transaction-runtime.js');
const { tagged, bytes, concat } = await compilerModule('dist/compiler.js');
const { schnorr } = await compilerModule('node_modules/@noble/curves/esm/secp256k1.js');
const { blake3 } = await compilerModule('node_modules/@noble/hashes/esm/blake3.js');

const hex = (b) => Buffer.from(b).toString('hex');
const unhex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
const secret = (n) => n.toString(16).padStart(64, '0');

function keyhashArtifact(xonly) {
  const program = concat(Uint8Array.of(0x7a, 0xba, 0x20), blake3(xonly), Uint8Array.of(0x92, 0xbb));
  const leaf = hex(tagged('branch', concat(Uint8Array.of(0), bytes(program))));
  return {
    schema: 'lotus-v2/contract-artifact/2',
    target: 'P01-P02-P03-candidate-2026-10-14',
    contract: 'KeyHash',
    kind: 'contract',
    constructor: [],
    bindings: [],
    methods: [{
      name: 'spend', invocation: 'spend',
      args: [{ name: 'signature', type: 'Signature' }, { name: 'publicKey', type: 'PublicKey' }],
      scriptHex: hex(program), leaf, proof: [], root: leaf,
    }],
    policy: { branches: [leaf], paths: [[0]], root: leaf, treeRecipe: 'sorted-leaves-largest-power-split-v1' },
  };
}

const payment = (value, root) => ({ flags: 0, value, branches: [root], paths: [[0]] });

function scenario(name, chainId, inputs, outputs, lock = 0n) {
  const keys = inputs.map((i) => {
    const sk = secret(i.secret);
    const xonly = schnorr.getPublicKey(sk);
    return { sk, xonly, artifact: keyhashArtifact(xonly) };
  });
  const intent = {
    profile: 'P01-P02-P03-candidate-2026-10-14',
    chainId,
    lock,
    dustLimitAtoms: 546000n,
    inputs: inputs.map((i, n) => ({
      kind: 'spend', prevTxid: i.prevTxid, prevIndex: i.prevIndex, sequence: 0xffffffff,
      coin: payment(i.value, keys[n].artifact.policy.root), pathIndex: 0,
      witnesses: [{ artifact: keys[n].artifact, methodName: 'spend', args: { signature: null, publicKey: keys[n].xonly } }],
    })),
    outputs: outputs.map((o) => payment(o.value, o.root ?? keyhashArtifact(schnorr.getPublicKey(secret(o.secret))).policy.root)),
  };
  const plan = prepareTransactionCall(intent);
  const sigs = {};
  for (const r of plan.requests) {
    sigs[r.key] = schnorr.sign(unhex(r.digest), keys[r.inputIndex].sk, new Uint8Array(32));
  }
  const final = finalizeTransactionCall(plan, sigs);
  return {
    name,
    chain_id: chainId,
    lock: lock.toString(),
    inputs: inputs.map((i, n) => ({
      secret: keys[n].sk, xonly: hex(keys[n].xonly), prev_txid: i.prevTxid, prev_index: i.prevIndex,
      value: i.value.toString(), coin_root: keys[n].artifact.policy.root,
    })),
    outputs: intent.outputs.map((o) => ({ value: o.value.toString(), root: o.branches[0] })),
    digests: plan.requests.map((r) => r.digest),
    unsigned_wire: hex(plan.unsignedWire),
    wire: hex(final.wire),
    txid: final.txid,
    txhash: final.txhash,
    fee: plan.feeAtoms.toString(),
    minimum_fee_compiler: plan.minimumFeeAtoms.toString(),
  };
}

const zero = '00'.repeat(32);
const out = {
  source: 'tools/lotus-v2-compiler dist/transaction-runtime.js + @noble/curves 1.9.1 schnorr, aux = 0',
  scenarios: [
    scenario('one keyhash input to recipient and change, regtest', zero,
      [{ secret: 1n, prevTxid: 'aa'.repeat(32), prevIndex: 0, value: 5000000000n }],
      [{ value: 1000000000n, secret: 2n }, { value: 3999700000n, secret: 3n }]),
    scenario('two keyhash inputs, explicit root output, chain 00..1f', Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join(''),
      [{ secret: 7n, prevTxid: '11'.repeat(32), prevIndex: 1, value: 700000000n },
       { secret: 8n, prevTxid: '22'.repeat(32), prevIndex: 300, value: 800000000n }],
      [{ value: 1499000000n, root: '33'.repeat(32) }], 0x6401n),
  ],
};
console.log(JSON.stringify(out, null, 2));
