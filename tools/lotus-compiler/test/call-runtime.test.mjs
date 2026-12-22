import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { schnorr } from '@noble/curves/secp256k1';
import { bytes, concat, hex, tagged, unhex } from '../dist/compiler.js';
import {
  READ_INPUT_WIRE_BYTES,
  callSigningMessage,
  encodeCallReadInput,
  encodeCallValue,
  estimateCallFee,
  finalizeContractCall,
  methodRoot,
  prepareContractCall,
} from '../dist/call-runtime.js';
import {
  estimateTransactionCuAndFee,
  finalizeTransactionCall,
  prepareTransactionCall,
} from '../dist/transaction-runtime.js';
import { decodeTransaction, identityDigests, readsRoot, signingMessage } from '../dist/vm.js';
import { compileContract } from '../dist/generic.js';

const key3 = schnorr.getPublicKey(unhex('00'.repeat(31) + '03'));
const key4 = schnorr.getPublicKey(unhex('00'.repeat(31) + '04'));
// Artifacts carry their source, and the runtime recompiles it, so the test compiles one.
const source = `contract TwoKeys<a: PublicKey, b: PublicKey> {
  function spend0(signature: Signature) { require(checksig(signature, a)); }
  function spend1(signature: Signature) { require(checksig(signature, b)); } }`;
const artifact = compileContract(source, { contract: 'TwoKeys', bindings: { TwoKeys: { a: hex(key3), b: hex(key4) } } });
const scripts = artifact.methods.map(m => m.scriptHex);
const leaves = scripts.map(s => hex(tagged('branch', concat(Uint8Array.of(0), bytes(unhex(s))))));
const root = methodRoot(scripts[0], [leaves[1]]);
const output = { value: 1000n, branches: [root], paths: [[0]] };
const context = { profile: artifact.target, chainId: '44'.repeat(32), prevTxid: '11'.repeat(32), prevIndex: 0,
  sequence: 0xffffffff, coin: { ...output, value: 2000n }, outputs: [output] };

test('two methods select distinct P02 leaves and P01 signing messages', () => {
  assert.equal(artifact.policy.root, root);
  assert.deepEqual(scripts, [key3, key4].map(k => `20${hex(k)}bc4e`));
  const plans = [0, 1].map(i => prepareContractCall(artifact, `spend${i}`, context, { signature: null }));
  assert.notEqual(plans[0].txid, plans[1].txid);
  assert.notEqual(plans[0].requests[0].digest, plans[1].requests[0].digest);
  assert.deepEqual(plans.map(p => p.requests[0].leaf), leaves);
  for (const [i, plan] of plans.entries()) {
    const sig = schnorr.sign(unhex(plan.requests[0].digest), unhex('00'.repeat(31) + `0${i+3}`), new Uint8Array(32));
    const complete = finalizeContractCall(plan, { signature: sig });
    assert.equal(complete.txid, plan.txid);
    assert.notEqual(complete.txhash, plan.txid);
    assert.equal(complete.stages.signature, 'unavailable');
  }
});

test('proof, policy, stale output and chain mutations reject', () => {
  assert.throws(() => prepareContractCall({ ...artifact, methods: [{ ...artifact.methods[0], proof: ['00'.repeat(32)] }, artifact.methods[1]] }, 'spend0', context, { signature: null }), /proof or root mismatch/);
  assert.throws(() => prepareContractCall(artifact, 'spend0', { ...context, coin: { ...context.coin, branches: [leaves[0]] } }, { signature: null }), /policy mismatch/);
  assert.throws(() => prepareContractCall({ ...artifact, constructor: [{ name: 'n', type: 'Int' }], bindings: [{ name: 'n', type: 'Int', value: '01' }] }, 'spend0', context, { signature: null }), /noncanonical Int binding/);
  const plan = prepareContractCall(artifact, 'spend0', context, { signature: null });
  context.outputs[0].value = 999n;
  assert.throws(() => finalizeContractCall(plan, { signature: new Uint8Array(64) }), /stale signing plan/);
  context.outputs[0].value = 1000n;
  context.chainId = '45'.repeat(32);
  assert.throws(() => finalizeContractCall(plan, { signature: new Uint8Array(64) }), /stale signing plan/);
  context.chainId = '44'.repeat(32);
});

test('typed values have exact P03 widths and FULL-only signature slots', () => {
  assert.equal(hex(encodeCallValue('Int', -1n)), 'ff'.repeat(16));
  assert.equal(hex(encodeCallValue('Bool', true)), '01' + '00'.repeat(15));
  assert.throws(() => encodeCallValue('Int', 2 ** 53), /int128 range/);
  assert.throws(() => encodeCallValue('Bool', 1n), /Bool required/);
  assert.throws(() => encodeCallValue('Signature', new Uint8Array(65)), /FULL signature/);
  assert.equal(encodeCallValue('Bytes(3)', new Uint8Array(2)).length, 2);
  assert.throws(() => encodeCallValue('Bytes(3)', new Uint8Array(4)), /length/);
  assert.throws(() => encodeCallValue('MethodLeafHash', new Uint8Array(31)), /length/);
  const plan = prepareContractCall(artifact, 'spend0', context, { signature: null });
  assert.throws(() => finalizeContractCall(plan, { signature: new Uint8Array(65) }), /FULL signature/);
  assert.throws(() => finalizeContractCall(plan, {}), /signature slots mismatch/);
});

test('maintained Python runtime reproduces both method wires, IDs and selectors', t => {
  const python = process.env.LOTUS_V2_PYTHON ?? 'python3';
  const probe = spawnSync(python, ['-c', 'import blake3'], { encoding: 'utf8' });
  if (probe.status !== 0) { t.skip('install python/requirements.txt and set LOTUS_V2_PYTHON'); return; }
  for (let i = 0; i < 2; i++) {
    const plan = prepareContractCall(artifact, `spend${i}`, context, { signature: null });
    const signature = schnorr.sign(unhex(plan.requests[0].digest), unhex('00'.repeat(31) + `0${i+3}`), new Uint8Array(32));
    const final = finalizeContractCall(plan, { signature });
    const payload = { artifact, method: `spend${i}`, signature: hex(signature), context: { ...context,
      coin: { ...context.coin, value: context.coin.value.toString() },
      outputs: context.outputs.map(x => ({ ...x, value: x.value.toString() })) } };
    const run = spawnSync(python, ['test/python-call-run.py'], { input: JSON.stringify(payload), encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const actual = JSON.parse(run.stdout);
    assert.deepEqual(actual, { wire: hex(final.wire), txid: final.txid, txhash: final.txhash,
      digest: plan.requests[0].digest, leaf: plan.requests[0].leaf });
  }
});

test('call-runtime with reads matches transaction-runtime and vm wire, TxID, TxHash, ReadsRoot, sighash modes 00/01/02, and fees', () => {
  const reads = [
    { prevTxid: '22'.repeat(32), prevIndex: 1 },
    { prevTxid: '33'.repeat(32), prevIndex: 2 },
  ];
  const feePolicy = {
    parameters: { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 1000n, dustLimitAtoms: 546n },
  };
  const baseCtx = {
    ...context,
    coin: { ...output, value: 100_000n },
    outputs: [{ ...output, value: 90_000n }],
  };
  const readCtx = { ...baseCtx, reads };

  // Each encoded read is 41 bytes: prevTxid(32) + prevIndex(4) + sequence(ffffffff) + flags(05).
  assert.equal(READ_INPUT_WIRE_BYTES, 41);
  const enc0 = encodeCallReadInput(reads[0]);
  assert.equal(enc0.length, 41);
  assert.equal(hex(enc0), `${'22'.repeat(32)}01000000ffffffff05`);

  // Empty reads array matches omitted reads byte-for-byte.
  const planPlain = prepareContractCall(artifact, 'spend0', baseCtx, { signature: null });
  const planEmpty = prepareContractCall(artifact, 'spend0', { ...baseCtx, reads: [] }, { signature: null });
  assert.equal(planEmpty.txid, planPlain.txid);
  assert.equal(hex(planEmpty.unsignedWire), hex(planPlain.unsignedWire));
  assert.equal(planPlain.readsRoot, undefined);
  assert.equal(planEmpty.readsRoot, undefined);

  // Plan & finalize via call-runtime and compare with transaction-runtime.
  const planWithReads = prepareContractCall(artifact, 'spend0', { ...readCtx, fee: feePolicy }, { signature: null });
  const sig = schnorr.sign(unhex(planWithReads.requests[0].digest), unhex('00'.repeat(31) + '03'), new Uint8Array(32));
  const finalWithReads = finalizeContractCall(planWithReads, { signature: sig });

  const txIntent = (sigMode = null, intentReads = reads) => ({
    profile: artifact.target,
    chainId: baseCtx.chainId,
    fee: feePolicy,
    inputs: [{
      kind: 'spend',
      prevTxid: baseCtx.prevTxid,
      prevIndex: baseCtx.prevIndex,
      sequence: baseCtx.sequence,
      coin: { flags: 0, ...baseCtx.coin },
      pathIndex: 0,
      witnesses: [{ artifact, methodName: 'spend0', args: { signature: sigMode } }],
    }],
    ...(intentReads?.length ? { reads: intentReads } : {}),
    outputs: baseCtx.outputs.map(o => ({ flags: 0, ...o })),
  });

  const txPlan0 = prepareTransactionCall(txIntent(null));
  const txFinal0 = finalizeTransactionCall(txPlan0, { '0:0:signature': sig });
  assert.equal(planWithReads.txid, txPlan0.txid);
  assert.equal(hex(planWithReads.unsignedWire), hex(txPlan0.unsignedWire));
  assert.equal(finalWithReads.txid, txFinal0.txid);
  assert.equal(finalWithReads.txhash, txFinal0.txhash);
  assert.equal(hex(finalWithReads.wire), hex(txFinal0.wire));

  // Verify decoded wire via vm.ts: header input count is 1 + 2 = 3, readsRoot and mode 00/01/02 sighashes match.
  const decoded = decodeTransaction(finalWithReads.wire);
  assert.equal(decoded.inputs.length, 1);
  assert.deepEqual(
    decoded.reads.map(r => [hex(r.prevTxid), r.prevIndex]),
    reads.map(r => [r.prevTxid, r.prevIndex]),
  );
  const vmIds = identityDigests(decoded, unhex(baseCtx.chainId));
  assert.equal(planWithReads.readsRoot, hex(readsRoot(decoded)));
  assert.equal(planWithReads.readsRoot, hex(vmIds.readsRoot));

  const vmCoin = { flags: 0, value: baseCtx.coin.value, branches: baseCtx.coin.branches.map(b => unhex(b, 32)), paths: baseCtx.coin.paths };
  for (const [mode, label] of [[0, null], [1, 'OWN_INPUT_ALL_OUTPUTS'], [2, 'OWN_INPUT_ONE_OUTPUT']]) {
    const fromCall = callSigningMessage(artifact, 'spend0', readCtx, mode);
    const fromTx = prepareTransactionCall(txIntent(label)).requests[0].digest;
    const fromVm = hex(signingMessage(decoded, unhex(baseCtx.chainId), [vmCoin], 0, 0, mode));
    assert.equal(fromCall, fromTx, `mode ${mode} parity with transaction-runtime`);
    assert.equal(fromCall, fromVm, `mode ${mode} parity with vm`);
    // Without reads, mode 01/02 digests differ because ReadsRoot is omitted when empty.
    const plainDigest = callSigningMessage(artifact, 'spend0', baseCtx, mode);
    assert.notEqual(fromCall, plainDigest, `mode ${mode} must commit to reads`);
    assert.equal(plainDigest, prepareTransactionCall(txIntent(label, null)).requests[0].digest);
  }

  // Fee calculation matches transaction-runtime (+41 wire bytes / +82 CU per read, no dust credit).
  const feePlain = estimateCallFee(artifact, 'spend0', baseCtx, { signature: null }, feePolicy);
  const feeReads = estimateCallFee(artifact, 'spend0', readCtx, { signature: null }, feePolicy);
  const txFeeReads = estimateTransactionCuAndFee(txIntent(null));
  assert.deepEqual(feeReads, txFeeReads);
  assert.deepEqual(planWithReads.feeRequirement, txFeeReads);
  assert.equal(feeReads.wireBytes - feePlain.wireBytes, 2 * 41);
  assert.equal(feeReads.transactionCostCu - feePlain.transactionCostCu, 164n);
  assert.equal(feeReads.removalDiscountAtoms, feePlain.removalDiscountAtoms);

  // Stale reads mutation before finalizeContractCall rejects.
  const mutableReads = [{ prevTxid: '22'.repeat(32), prevIndex: 1 }];
  const mutablePlan = prepareContractCall(artifact, 'spend0', { ...baseCtx, reads: mutableReads }, { signature: null });
  mutableReads.push({ prevTxid: '33'.repeat(32), prevIndex: 2 });
  assert.throws(() => finalizeContractCall(mutablePlan, { signature: new Uint8Array(64) }), /stale signing plan/);

  // Rejects duplicate outpoints (spent coin or repeated read), non-lowercase hex, and > 256 total inputs.
  assert.throws(
    () => prepareContractCall(artifact, 'spend0', { ...baseCtx, reads: [{ prevTxid: baseCtx.prevTxid, prevIndex: 0 }] }, { signature: null }),
    /duplicate input outpoint/,
  );
  assert.throws(
    () => prepareContractCall(artifact, 'spend0', { ...baseCtx, reads: [reads[0], { prevTxid: '22'.repeat(32), prevIndex: 1 }] }, { signature: null }),
    /duplicate input outpoint/,
  );
  assert.throws(
    () => prepareContractCall(artifact, 'spend0', { ...baseCtx, reads: [{ prevTxid: 'AA'.repeat(32), prevIndex: 0 }] }, { signature: null }),
    /expected lowercase hex of 32 bytes/,
  );
  const reads255 = Array.from({ length: 255 }, (_, i) => ({ prevTxid: '55'.repeat(32), prevIndex: i }));
  const plan256 = prepareContractCall(artifact, 'spend0', { ...baseCtx, reads: reads255 }, { signature: null });
  assert.equal(decodeTransaction(plan256.unsignedWire).reads.length, 255);
  const reads256 = Array.from({ length: 256 }, (_, i) => ({ prevTxid: '55'.repeat(32), prevIndex: i }));
  assert.throws(
    () => prepareContractCall(artifact, 'spend0', { ...baseCtx, reads: reads256 }, { signature: null }),
    /C06 caps inputs at 256/,
  );
});
