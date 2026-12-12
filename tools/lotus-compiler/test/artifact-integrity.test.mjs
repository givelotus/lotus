const testRates = { relayAtomsPerKcu: 1000n, floorAtomsPerKcu: 250n, dustLimitAtoms: 546n };
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { schnorr } from "@noble/curves/secp256k1";
import { compileContract } from "../dist/generic.js";
import { assertContractArtifact } from "../dist/call-runtime.js";
import { hex, unhex } from "../dist/compiler.js";
import { prepareTransactionCall } from "../dist/transaction-runtime.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const key = (n) => hex(schnorr.getPublicKey(unhex(n.toString(16).padStart(64, "0"))));
const source = `contract Htlc<recipient: PublicKey, sender: PublicKey, digest: Bytes32, refundHeight: Int> {
  function claim(signature: Signature, preimage: Bytes32) { require(sha256(preimage) == digest); require(checksig(signature, recipient)); }
  function refund(signature: Signature) { require(check_lock(1, refundHeight)); require(checksig(signature, sender)); }
}`;
const bindings = { Htlc: { recipient: key(1), sender: key(2), digest: "11".repeat(32), refundHeight: "100" } };
const htlc = compileContract(source, { contract: "Htlc", bindings });

test("artifacts record the compiler, its version, edition and optimizer", () => {
  assert.deepEqual(htlc.compiler, { name: pkg.name, version: pkg.version, edition: "2026.2", optimizerVersion: "v1" });
  const plain = compileContract(source, { contract: "Htlc", bindings, optimize: false });
  assert.equal(plain.compiler.optimizerVersion, "none");
  assert.notEqual(plain.policy.root, htlc.policy.root);
  assert.equal(compileContract(source, { contract: "Htlc", bindings, optimizerVersion: "none" }).compiler.optimizerVersion, "none");
});

test("artifacts carry the source and options that reproduce them", () => {
  assert.equal(htlc.source.text, source);
  assert.deepEqual(htlc.source.bindings, { Htlc: { recipient: key(1), sender: key(2), digest: "11".repeat(32), refundHeight: "100" } });
  assertContractArtifact(htlc);
});

const plan = (artifact) => prepareTransactionCall({
  profile: "P01-P02-P03-candidate-2026-10-14", chainId: "44".repeat(32),
  fee: { parameters: testRates },
  inputs: [{ kind: "spend", prevTxid: "11".repeat(32), prevIndex: 0, sequence: 0xffffffff, pathIndex: 0,
    coin: { flags: 0, value: 100_000n, branches: [htlc.policy.root], paths: [[0]] },
    witnesses: [{ artifact, methodName: "claim", args: { signature: null, preimage: new Uint8Array(32) } }] }],
  outputs: [{ flags: 0, value: 99_000n, branches: [htlc.policy.root], paths: [[0]] }],
});

test("the evaluator's tampered artifacts are rejected (work/t-tamper.mjs)", () => {
  plan(htlc);
  const script = structuredClone(htlc);
  script.methods[0].scriptHex = script.methods[0].scriptHex.replace(/b8/, "b9");
  assert.throws(() => plan(script), /method proof or root mismatch|does not match its source/);
  // The displayed recipient is a lie; the script still pays key(1).
  const shown = structuredClone(htlc);
  shown.bindings[0].value = key(3);
  assert.throws(() => plan(shown), /artifact does not match its source: bindings/);
  // Reordered ABI arguments would sign and push the wrong values.
  const reordered = structuredClone(htlc);
  reordered.methods.find((m) => m.name === "claim").args.reverse();
  assert.throws(() => plan(reordered), /artifact does not match its source: methods/);
  // Editing the embedded source or its bindings changes the scripts, so the root no longer matches.
  const edited = structuredClone(htlc);
  edited.source.bindings.Htlc.recipient = key(3);
  edited.bindings[0].value = key(3);
  assert.throws(() => plan(edited), /artifact does not match its source/);
  // Metadata that would mislead a reader is checked too.
  for (const mutate of [(a) => { a.compiler.optimizerVersion = "none"; }, (a) => { a.compiler.version = "9.9.9"; },
    (a) => { a.constructor.reverse(); a.bindings.reverse(); }, (a) => { a.methods[0].staticResources.scriptBytes++; }]) {
    const changed = structuredClone(htlc); mutate(changed);
    assert.throws(() => assertContractArtifact(changed), /does not match its source|compiler|constructor/);
  }
  const bare = structuredClone(htlc); delete bare.source;
  assert.throws(() => assertContractArtifact(bare), /artifact has no source/);
});
