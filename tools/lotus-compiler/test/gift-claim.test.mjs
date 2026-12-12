const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n };
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1';
import {
  compileContract,
  compileContractTemplate,
  instantiateContractArtifact,
  lintContract,
} from '../dist/generic.js';
import { assertContractArtifact } from '../dist/call-runtime.js';
import { hex, unhex } from '../dist/compiler.js';
import {
  estimateTransactionCuAndFee,
  finalizeTransactionCall,
  prepareTransactionCall,
} from '../dist/transaction-runtime.js';
import { pythonWith, referencePython } from './support.mjs';

const source = readFileSync(new URL('../examples/gallery/gift_claim.lotus', import.meta.url), 'utf8');
const templateFixture = JSON.parse(readFileSync(new URL('../fixtures/gift-claim-template.json', import.meta.url), 'utf8'));
const runtimeFixture = JSON.parse(readFileSync(new URL('../fixtures/gift-claim-runtime.json', import.meta.url), 'utf8'));
const resetFixture = JSON.parse(readFileSync(new URL('./fixtures/reset-gift-claim.json', import.meta.url), 'utf8'));
const sourceFile = 'examples/gallery/gift_claim.lotus';
const schemaV2 = JSON.parse(readFileSync(new URL('../artifact-v2.schema.json', import.meta.url), 'utf8'));

const privKey = (n) => unhex(n.toString(16).padStart(64, '0'), 32);
const pubKeyHex = (n) => hex(schnorr.getPublicKey(privKey(n)));

const { python: vmPython, reference } = referencePython(['blake3', 'coincurve']) ?? {};
const signedVmTest = {
  skip: !vmPython && 'set LOTUS_V2_PYTHON to a Python with reference VM, blake3, and coincurve',
};
const runner = fileURLToPath(new URL('cabi04-reference.py', import.meta.url));
const pythonRuntimeDir = fileURLToPath(new URL('../python', import.meta.url));

test('gift_claim.lotus compiles cleanly with zero lint warnings and matches schema v2', () => {
  const template = compileContractTemplate(source, { contract: 'GiftClaim' }, 'examples/gallery/gift_claim.lotus');
  assert.deepEqual(template, templateFixture);
  assertContractArtifact(template);

  const warnings = lintContract(source, {
    contract: 'GiftClaim',
    bindings: { GiftClaim: runtimeFixture.instance.bindings },
  });
  assert.deepEqual(warnings, []);

  const pyJsonSchema = pythonWith(['jsonschema']);
  if (pyJsonSchema) {
    const check = spawnSync(
      pyJsonSchema,
      ['-c', 'import json,sys,jsonschema; s,a=json.load(sys.stdin); jsonschema.validate(a,s)'],
      { input: JSON.stringify([schemaV2, template]), encoding: 'utf8' },
    );
    assert.equal(check.status, 0, check.stderr);
  }
});

test('on-device instantiateContractArtifact matches full compileContract byte-for-byte', () => {
  for (const bindings of [runtimeFixture.instance.bindings, runtimeFixture.secondInstance.bindings]) {
    const instantiated = instantiateContractArtifact(templateFixture, bindings);
    const compiled = compileContract(
      source,
      {
        contract: 'GiftClaim',
        bindings: { GiftClaim: bindings },
        includeTemplateSlots: true,
      },
      'examples/gallery/gift_claim.lotus',
    );
    assert.deepEqual(instantiated, compiled);
    assertContractArtifact(instantiated);
  }

  // Distinct bindings produce distinct policy roots and method leaves.
  const first = instantiateContractArtifact(templateFixture, runtimeFixture.instance.bindings);
  const second = instantiateContractArtifact(templateFixture, runtimeFixture.secondInstance.bindings);
  assert.notEqual(first.policy.root, second.policy.root);
  assert.notEqual(first.methods[0].leaf, second.methods[0].leaf);
  assert.notEqual(first.methods[1].leaf, second.methods[1].leaf);
});

test('instantiateContractArtifact handles variable-width Bytes(N) and rejects invalid bindings', () => {
  const varSource = `contract TagLock<tag: Bytes(100), owner: PublicKey> {
    function spend(signature: Signature, pre: Bytes(100)) {
      require(pre == tag);
      require(checksig(signature, owner));
    }
  }`;
  const varTemplate = compileContractTemplate(varSource, { contract: 'TagLock' }, 'tag_lock.lotus');
  for (const tag of ['', 'ab', 'cd'.repeat(32), 'ef'.repeat(80)]) {
    const bindings = { tag, owner: pubKeyHex(7) };
    const instantiated = instantiateContractArtifact(varTemplate, bindings);
    const compiled = compileContract(
      varSource,
      { contract: 'TagLock', bindings: { TagLock: bindings }, includeTemplateSlots: true },
      'tag_lock.lotus',
    );
    assert.deepEqual(instantiated, compiled);
    assertContractArtifact(instantiated);
  }

  assert.throws(
    () => instantiateContractArtifact(templateFixture, { claim_key: pubKeyHex(1), refund_key: pubKeyHex(2) }),
    /missing constructor binding/,
  );
  assert.throws(
    () => instantiateContractArtifact(templateFixture, { ...runtimeFixture.instance.bindings, extra: '1' }),
    /unexpected constructor binding/,
  );
  assert.throws(
    () => instantiateContractArtifact(templateFixture, { ...runtimeFixture.instance.bindings, claim_key: '00'.repeat(32) }),
    /PublicKey is not a BIP340 x-only curve point/,
  );
  const withoutSlots = compileContract(source, {
    contract: 'GiftClaim',
    bindings: { GiftClaim: runtimeFixture.instance.bindings },
  });
  assert.throws(
    () => instantiateContractArtifact(withoutSlots, runtimeFixture.secondInstance.bindings),
    /no templateSlots/,
  );
});

function giftIntent(fixture, instance, methodName, commitmentProfile) {
  const vec = fixture[methodName];
  return {
    profile: fixture.profile,
    chainId: fixture.chainId,
    ...(commitmentProfile ? { commitmentProfile } : {}),
    ...(vec.lock !== '0' ? { lock: BigInt(vec.lock) } : {}),
    fee: { parameters: testRates },
    inputs: [
      {
        kind: 'spend',
        prevTxid: vec.prevTxid,
        prevIndex: vec.prevIndex,
        sequence: vec.sequence,
        pathIndex: 0,
        coin: {
          flags: 0,
          value: BigInt(vec.giftValueAtoms),
          branches: [instance.policy.root],
          paths: [[0]],
        },
        witnesses: [{ artifact: instance, methodName, args: { signature: 'FULL' } }],
      },
    ],
    outputs: [],
    change: {
      output: {
        flags: 0,
        branches: [vec.recipientBranchRoot],
        paths: [[0]],
      },
    },
  };
}

function checkGiftFixture(template, fixture, commitmentProfile) {
  const instance = instantiateContractArtifact(template, fixture.instance.bindings);
  assert.equal(instance.commitmentProfile, commitmentProfile);
  assert.equal(instance.policy.root, fixture.instance.policyRoot);
  for (const expected of fixture.instance.methods) {
    const actual = instance.methods.find((m) => m.name === expected.name);
    assert.ok(actual);
    assert.equal(actual.scriptHex, expected.scriptHex);
    assert.equal(actual.leaf, expected.leaf);
    assert.deepEqual(actual.proof, expected.proof);
    assert.equal(actual.root, expected.root);
    assert.deepEqual(actual.templateSlots, expected.templateSlots);
  }

  for (const [methodName, vec] of [
    ['claim', fixture.claim],
    ['refund', fixture.refund],
  ]) {
    const intent = giftIntent(fixture, instance, methodName, commitmentProfile);
    const est = estimateTransactionCuAndFee(intent);
    assert.equal(est.requiredFeeAtoms.toString(), vec.requiredFeeAtoms);
    const plan = prepareTransactionCall(intent);
    assert.equal(plan.projectedFullBytes, vec.projectedFullBytes);
    assert.equal(plan.feeAtoms.toString(), vec.feeAtoms);
    assert.equal(plan.minimumFeeAtoms.toString(), vec.minimumFeeAtoms);
    assert.equal(plan.requiredFeeAtoms.toString(), vec.requiredFeeAtoms);
    assert.equal(plan.intent.outputs[0].value.toString(), vec.outputValueAtoms);
    assert.equal(hex(plan.unsignedWire), vec.unsignedWireHex);
    assert.equal(plan.requests.length, 1);
    assert.equal(plan.requests[0].digest, vec.request.digest);
    const fixtureKey = runtimeFixture.instance[`${methodName}PrivateKeyHex`];
    const signature = schnorr.sign(unhex(plan.requests[0].digest, 32), unhex(fixtureKey, 32), new Uint8Array(32));
    assert.equal(hex(signature), vec.signatureHex);
    const final = finalizeTransactionCall(plan, {
      [plan.requests[0].key]: signature,
    });
    assert.equal(final.txid, vec.txid);
    assert.equal(final.txhash, vec.txhash);
    assert.equal(hex(final.wire), vec.wireHex);
  }
}

test('commissioned and reset GiftClaim reproduce exact claim and refund transactions', () => {
  const resetTemplate = compileContractTemplate(
    source, { contract: 'GiftClaim', commitmentProfile: 'reset' }, sourceFile,
  );
  assert.equal(resetTemplate.policy.root, resetFixture.templateRoot);
  assert.equal(resetTemplate.commitmentProfile, 'reset');
  for (const bindings of [resetFixture.instance.bindings, resetFixture.secondInstance.bindings]) {
    const instance = instantiateContractArtifact(resetTemplate, bindings);
    assert.deepEqual(instance, compileContract(source, {
      contract: 'GiftClaim', commitmentProfile: 'reset',
      bindings: { GiftClaim: bindings }, includeTemplateSlots: true,
    }, sourceFile));
    assertContractArtifact(instance);
  }
  assert.equal(
    instantiateContractArtifact(resetTemplate, resetFixture.secondInstance.bindings).policy.root,
    resetFixture.secondInstance.policyRoot,
  );
  checkGiftFixture(templateFixture, runtimeFixture);
  checkGiftFixture(resetTemplate, resetFixture, 'reset');
  checkGiftFixture(templateFixture, runtimeFixture);
});

test('GiftClaim rejects altered template commitments and a mismatched signing profile', () => {
  const resetTemplate = compileContractTemplate(
    source, { contract: 'GiftClaim', commitmentProfile: 'reset' }, sourceFile,
  );
  const bindings = resetFixture.instance.bindings;
  const { commitmentProfile, ...unstamped } = resetTemplate;
  assert.throws(() => instantiateContractArtifact(unstamped, bindings), /commitment root mismatch/);
  assert.throws(
    () => instantiateContractArtifact({ ...templateFixture, commitmentProfile }, bindings),
    /commitment root mismatch/,
  );
  const badProof = { ...resetTemplate, methods: resetTemplate.methods.map((method, index) =>
    index === 0 ? { ...method, proof: ['a1'.repeat(32)] } : method,
  ) };
  assert.throws(() => instantiateContractArtifact(badProof, bindings), /method proof mismatch/);

  const instance = instantiateContractArtifact(resetTemplate, bindings);
  assert.throws(() => prepareTransactionCall(giftIntent(resetFixture, instance, 'claim')), /commitment profile/);
  const commissioned = instantiateContractArtifact(templateFixture, runtimeFixture.instance.bindings);
  assert.throws(
    () => prepareTransactionCall(giftIntent(runtimeFixture, commissioned, 'refund', 'reset')),
    /commitment profile/,
  );
});

test('independent VMs accept the matching signed GiftClaim wire and reject the opposite profile', signedVmTest, () => {
  const resetReference = fileURLToPath(new URL('../../lotus-v2-reference/', import.meta.url));
  const signingRunner = fileURLToPath(new URL('./reference-signing.py', import.meta.url));
  const verify = (fixture, methodName, oracle) => {
    const vec = fixture[methodName];
    const run = spawnSync(vmPython, [signingRunner], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: oracle },
      input: JSON.stringify({
        wire: vec.wireHex,
        chain: fixture.chainId,
        coins: [{ flags: 0, value: vec.giftValueAtoms, branches: [fixture.instance.policyRoot], paths: [[0]] }],
        messages: [[0, 0, 0, null]],
        run: [[0, 0]],
      }),
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  for (const [fixture, matching, opposite] of [
    [runtimeFixture, reference, resetReference],
    [resetFixture, resetReference, reference],
  ]) {
    for (const methodName of ['claim', 'refund']) {
      const accepted = verify(fixture, methodName, matching);
      assert.deepEqual(accepted.messages, [fixture[methodName].request.digest]);
      assert.equal(accepted.run[0].status, 'accepted');
      assert.equal(verify(fixture, methodName, opposite).run[0].status, 'rejected');
    }
  }
});

test('Python runtime instantiates template without compiler and matches TS fixture byte-for-byte', (t) => {
  const py = pythonWith(['blake3']);
  if (!py) {
    t.skip('set LOTUS_V2_PYTHON to a Python with blake3');
    return;
  }
  const script = `
import json, sys
test_rates = {"relayAtomsPerKcu": 1000, "floorAtomsPerKcu": 250, "dustLimitAtoms": 546}
from lotus_v2_transaction_runtime import (
    finalize_transaction_call,
    instantiate_contract_artifact,
    prepare_transaction_call,
)

payload = json.load(sys.stdin)
template = payload["template"]
fixture = payload["fixture"]

inst = instantiate_contract_artifact(template, fixture["instance"]["bindings"])
assert inst["policy"]["root"] == fixture["instance"]["policyRoot"]
for expected in fixture["instance"]["methods"]:
    actual = next(m for m in inst["methods"] if m["name"] == expected["name"])
    assert actual["scriptHex"] == expected["scriptHex"]
    assert actual["leaf"] == expected["leaf"]
    assert actual["proof"] == expected["proof"]
    assert actual["root"] == expected["root"]
    assert actual["templateSlots"] == expected["templateSlots"]

inst2 = instantiate_contract_artifact(template, fixture["secondInstance"]["bindings"])
assert inst2["policy"]["root"] == fixture["secondInstance"]["policyRoot"]

for method_name in ("claim", "refund"):
    vec = fixture[method_name]
    intent = {
        "profile": fixture["profile"],
        "chainId": fixture["chainId"],
        "fee": {"parameters": test_rates},
        "inputs": [{
            "kind": "spend",
            "prevTxid": vec["prevTxid"],
            "prevIndex": vec["prevIndex"],
            "sequence": vec["sequence"],
            "pathIndex": 0,
            "coin": {
                "flags": 0,
                "value": int(vec["giftValueAtoms"]),
                "branches": [inst["policy"]["root"]],
                "paths": [[0]],
            },
            "witnesses": [{
                "artifact": inst,
                "methodName": method_name,
                "args": {"signature": "FULL"},
            }],
        }],
        "outputs": [],
        "change": {
            "output": {
                "flags": 0,
                "branches": [vec["recipientBranchRoot"]],
                "paths": [[0]],
            },
        },
    }
    if vec["lock"] != "0":
        intent["lock"] = int(vec["lock"])
    plan = prepare_transaction_call(intent)
    assert plan.projected_full_bytes == vec["projectedFullBytes"]
    assert str(plan.fee_atoms) == vec["feeAtoms"]
    assert str(plan.minimum_fee_atoms) == vec["minimumFeeAtoms"]
    assert str(plan.required_fee_atoms) == vec["requiredFeeAtoms"]
    assert str(plan.fee_requirement["requiredFeeAtoms"]) == vec["requiredFeeAtoms"]
    assert str(plan.intent["outputs"][0]["value"]) == vec["outputValueAtoms"]
    assert plan.unsigned_wire.hex() == vec["unsignedWireHex"]
    assert plan.requests[0]["digest"] == vec["request"]["digest"]
    final = finalize_transaction_call(plan, {plan.requests[0]["key"]: bytes.fromhex(vec["signatureHex"])})
    assert final["txid"] == vec["txid"]
    assert final["txhash"] == vec["txhash"]
    assert final["wire"].hex() == vec["wireHex"]
print("ok")
`;
  const run = spawnSync(py, ['-c', script], {
    input: JSON.stringify({ template: templateFixture, fixture: runtimeFixture }),
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: pythonRuntimeDir },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'ok');
});

test('P03 VM verifies GiftClaim claim succeeds and refund enforces height boundary', signedVmTest, () => {
  const instance = instantiateContractArtifact(templateFixture, runtimeFixture.instance.bindings);
  const claimMethod = instance.methods.find((m) => m.name === 'claim');
  const refundMethod = instance.methods.find((m) => m.name === 'refund');
  const claimSk = unhex(runtimeFixture.instance.claimPrivateKeyHex, 32);
  const refundSk = unhex(runtimeFixture.instance.refundPrivateKeyHex, 32);
  const refundHeight = runtimeFixture.refund.refundHeight;

  const runVm = (c) => {
    const p = spawnSync(vmPython, [runner], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: reference },
      input: JSON.stringify(c),
    });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  };
  const signCase = (c, sk) => {
    const req = runVm({ ...c, prepare: true });
    assert.ok(req.message, JSON.stringify(req));
    const sig = schnorr.sign(unhex(req.message, 32), sk, new Uint8Array(32));
    return { ...c, args: [hex(sig)] };
  };

  const nativeCoin = (branchRoot, value = 100000) => ({
    flags: 0,
    value,
    branches: [branchRoot],
    paths: [[0]],
  });

  // 1. claim succeeds with claim_key, fails with refund_key
  const claimBase = {
    script: claimMethod.scriptHex,
    proof: claimMethod.proof,
    args: ['00'.repeat(64)],
    coin: nativeCoin(instance.policy.root, 100000),
    outputs: [nativeCoin(runtimeFixture.claim.recipientBranchRoot, 89790)],
  };
  assert.equal(runVm(signCase(claimBase, claimSk)).status, 'accepted');
  assert.equal(runVm(signCase(claimBase, refundSk)).status, 'rejected');

  // 2. refund fails at height < refund_height, succeeds at height >= refund_height
  const refundBase = {
    script: refundMethod.scriptHex,
    proof: refundMethod.proof,
    args: ['00'.repeat(64)],
    coin: nativeCoin(instance.policy.root, 100000),
    outputs: [nativeCoin(runtimeFixture.refund.recipientBranchRoot, 89190)],
  };
  assert.equal(
    runVm(signCase({ ...refundBase, lock: (refundHeight - 1) * 256 + 1 }, refundSk)).status,
    'rejected',
    'refund must fail when height < refund_height',
  );
  assert.equal(
    runVm(signCase({ ...refundBase, lock: refundHeight * 256 + 1 }, refundSk)).status,
    'accepted',
    'refund must succeed when height == refund_height',
  );
  assert.equal(
    runVm(signCase({ ...refundBase, lock: (refundHeight + 1) * 256 + 1 }, refundSk)).status,
    'accepted',
    'refund must succeed when height > refund_height',
  );
  // Wrong lock kind (timestamp kind=2 instead of height kind=1), disabled lock (0), and wrong signer all fail
  assert.equal(
    runVm(signCase({ ...refundBase, lock: refundHeight * 256 + 2 }, refundSk)).status,
    'rejected',
  );
  assert.equal(
    runVm(signCase({ ...refundBase, lock: 0 }, refundSk)).status,
    'rejected',
  );
  assert.equal(
    runVm(signCase({ ...refundBase, lock: refundHeight * 256 + 1 }, claimSk)).status,
    'rejected',
  );
});
