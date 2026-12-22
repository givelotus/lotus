#!/usr/bin/env node
const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n };
/**
 * Generate canonical cross-language fixtures for GiftClaim:
 *   - fixtures/gift-claim-template.json (lotus/contract-artifact/2 template with templateSlots)
 *   - fixtures/gift-claim-runtime.json  (byte-exact TS / Python / Dart test vectors)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import { compileContractTemplate, instantiateContractArtifact } from '../../dist/generic.js';
import { hex, unhex } from '../../dist/compiler.js';
import {
  estimateTransactionCuAndFee,
  finalizeTransactionCall,
  prepareTransactionCall,
} from '../../dist/transaction-runtime.js';

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const sourcePath = join(root, 'examples/gallery/gift_claim.lotus');
const source = readFileSync(sourcePath, 'utf8');

const privKey = (n) => unhex(n.toString(16).padStart(64, '0'), 32);
const pubKeyHex = (n) => hex(schnorr.getPublicKey(privKey(n)));
const signDet = (digestHex, keyNum) =>
  schnorr.sign(unhex(digestHex, 32), privKey(keyNum), new Uint8Array(32));

const serializeBigInts = (obj) =>
  JSON.parse(
    JSON.stringify(obj, (_, v) =>
      typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? hex(v) : v,
    ),
  );

// 1. Canonical GiftClaim template artifact (lotus/contract-artifact/2 with templateSlots)
const template = compileContractTemplate(source, { contract: 'GiftClaim' }, 'examples/gallery/gift_claim.lotus');
writeFileSync(
  join(root, 'fixtures/gift-claim-template.json'),
  JSON.stringify(template, null, 2) + '\n',
);

// 2. Primary instance bindings
const claimKeyNum = 11;
const refundKeyNum = 22;
const refundHeight = 850000;
const instanceBindings = {
  claim_key: pubKeyHex(claimKeyNum),
  refund_key: pubKeyHex(refundKeyNum),
  refund_height: String(refundHeight),
};
const instance = instantiateContractArtifact(template, instanceBindings);

// Second instance bindings (proves distinct params yield distinct roots/leaves/proofs)
const secondBindings = {
  claim_key: pubKeyHex(33),
  refund_key: pubKeyHex(44),
  refund_height: '900123',
};
const secondInstance = instantiateContractArtifact(template, secondBindings);

const chainId = '44'.repeat(32);
const fundingTxid = 'aa'.repeat(32);
const recipientRoot = 'bb'.repeat(32);
const refundRecipientRoot = 'cc'.repeat(32);
const giftValueAtoms = 100_000n;
const profile = 'P01-P02-P03-candidate-2026-10-14';

// 3. Claim spend (sweeps full gift minus cu-share fee using intent.change)
const claimIntent = {
  profile,
  chainId,
  fee: { parameters: testRates },
  inputs: [
    {
      kind: 'spend',
      prevTxid: fundingTxid,
      prevIndex: 0,
      sequence: 0xffffffff,
      pathIndex: 0,
      coin: {
        flags: 0,
        value: giftValueAtoms,
        branches: [instance.policy.root],
        paths: [[0]],
      },
      witnesses: [
        {
          artifact: instance,
          methodName: 'claim',
          args: { signature: 'FULL' },
        },
      ],
    },
  ],
  outputs: [],
  change: {
    output: {
      flags: 0,
      branches: [recipientRoot],
      paths: [[0]],
    },
  },
};
const claimEstimate = estimateTransactionCuAndFee(claimIntent);
const claimPlan = prepareTransactionCall(claimIntent);
const claimSig = signDet(claimPlan.requests[0].digest, claimKeyNum);
const claimFinal = finalizeTransactionCall(claimPlan, {
  [claimPlan.requests[0].key]: claimSig,
});

// 4. Refund spend (sets P01 height lock = (refund_height << 8) | 1)
const refundLock = (BigInt(refundHeight) << 8n) | 1n;
const refundIntent = {
  profile,
  chainId,
  lock: refundLock,
  fee: { parameters: testRates },
  inputs: [
    {
      kind: 'spend',
      prevTxid: fundingTxid,
      prevIndex: 0,
      sequence: 0xffffffff,
      pathIndex: 0,
      coin: {
        flags: 0,
        value: giftValueAtoms,
        branches: [instance.policy.root],
        paths: [[0]],
      },
      witnesses: [
        {
          artifact: instance,
          methodName: 'refund',
          args: { signature: 'FULL' },
        },
      ],
    },
  ],
  outputs: [],
  change: {
    output: {
      flags: 0,
      branches: [refundRecipientRoot],
      paths: [[0]],
    },
  },
};
const refundEstimate = estimateTransactionCuAndFee(refundIntent);
const refundPlan = prepareTransactionCall(refundIntent);
const refundSig = signDet(refundPlan.requests[0].digest, refundKeyNum);
const refundFinal = finalizeTransactionCall(refundPlan, {
  [refundPlan.requests[0].key]: refundSig,
});

const fixture = {
  schema: 'lotus/gift-claim-runtime-fixture/1',
  profile,
  chainId,
  feeParameters: serializeBigInts(testRates),
  templatePath: 'fixtures/gift-claim-template.json',
  instance: {
    bindings: instanceBindings,
    claimPrivateKeyHex: hex(privKey(claimKeyNum)),
    refundPrivateKeyHex: hex(privKey(refundKeyNum)),
    policyRoot: instance.policy.root,
    methods: instance.methods.map((m) => ({
      name: m.name,
      scriptHex: m.scriptHex,
      leaf: m.leaf,
      proof: m.proof,
      root: m.root,
      templateSlots: m.templateSlots,
    })),
  },
  secondInstance: {
    bindings: secondBindings,
    policyRoot: secondInstance.policy.root,
    methods: secondInstance.methods.map((m) => ({
      name: m.name,
      scriptHex: m.scriptHex,
      leaf: m.leaf,
      proof: m.proof,
      root: m.root,
    })),
  },
  claim: {
    prevTxid: fundingTxid,
    prevIndex: 0,
    sequence: 0xffffffff,
    lock: '0',
    giftValueAtoms: giftValueAtoms.toString(),
    recipientBranchRoot: recipientRoot,
    projectedFullBytes: claimPlan.projectedFullBytes,
    feeAtoms: claimPlan.feeAtoms.toString(),
    minimumFeeAtoms: claimPlan.minimumFeeAtoms.toString(),
    requiredFeeAtoms: claimPlan.requiredFeeAtoms.toString(),
    maxFeeAtoms: claimPlan.maxFeeAtoms.toString(),
    outputValueAtoms: claimPlan.intent.outputs[0].value.toString(),
    feeRequirement: serializeBigInts(claimEstimate),
    unsignedWireHex: hex(claimPlan.unsignedWire),
    request: serializeBigInts(claimPlan.requests[0]),
    signatureHex: hex(claimSig),
    txid: claimFinal.txid,
    txhash: claimFinal.txhash,
    wireHex: hex(claimFinal.wire),
  },
  refund: {
    prevTxid: fundingTxid,
    prevIndex: 0,
    sequence: 0xffffffff,
    refundHeight,
    lock: refundLock.toString(),
    giftValueAtoms: giftValueAtoms.toString(),
    recipientBranchRoot: refundRecipientRoot,
    projectedFullBytes: refundPlan.projectedFullBytes,
    feeAtoms: refundPlan.feeAtoms.toString(),
    minimumFeeAtoms: refundPlan.minimumFeeAtoms.toString(),
    requiredFeeAtoms: refundPlan.requiredFeeAtoms.toString(),
    maxFeeAtoms: refundPlan.maxFeeAtoms.toString(),
    outputValueAtoms: refundPlan.intent.outputs[0].value.toString(),
    feeRequirement: serializeBigInts(refundEstimate),
    unsignedWireHex: hex(refundPlan.unsignedWire),
    request: serializeBigInts(refundPlan.requests[0]),
    signatureHex: hex(refundSig),
    txid: refundFinal.txid,
    txhash: refundFinal.txhash,
    wireHex: hex(refundFinal.wire),
  },
};

writeFileSync(
  join(root, 'fixtures/gift-claim-runtime.json'),
  JSON.stringify(fixture, null, 2) + '\n',
);
console.log('Generated fixtures/gift-claim-template.json and fixtures/gift-claim-runtime.json');
console.log('  claim  txid:', claimFinal.txid, 'fee:', claimPlan.feeAtoms.toString(), 'bytes:', claimFinal.wire.length);
console.log('  refund txid:', refundFinal.txid, 'fee:', refundPlan.feeAtoms.toString(), 'bytes:', refundFinal.wire.length);
